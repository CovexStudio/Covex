import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { ArrowLeft, KeyRound, Loader2, Check } from '../lib/routeIcons.js';
import { Button } from '../components/ui/Button';
import CopyButton from '../components/CopyButton';
import { getJob } from '../lib/zkmarket/jobsApi';
import { zkSuccessRefusal } from '../lib/zkProofGate.js';
import { formatKasExact, truncateMiddle } from '../lib/format.js';

// ZK Market job detail (docs/ZK-MARKET.md): the full public statement of one
// job - escrow address, circuit, verification key hash, public inputs - plus
// the ONE action the market needs: a prover submits a proof, and that same
// transaction pays the prover and the winner at once. There is no claim step
// (owner directive 2026-08-13). The page degrades honestly while the market
// has not opened.

// One job fact: label + copyable mono value.
function Fact({ label, value, copyLabel }) {
  if (!value) return null;
  return (
    <div className="min-w-0">
      <div className="label-xs text-gray-400 light:text-slate-500 mb-1">{label}</div>
      <div className="flex items-center gap-1 min-w-0 font-mono text-[12px] text-gray-200 light:text-slate-700">
        <span className="truncate" title={String(value)}>{String(value)}</span>
        <CopyButton value={String(value)} label={copyLabel || `Copy ${label}`} size={11} />
      </div>
    </div>
  );
}

const TIMELINE = ['open', 'proof submitted', 'claimable', 'settled'];

export default function ZkMarketJob() {
  const { id } = useParams();
  const [state, setState] = useState({ loading: true, available: null, job: null });
  const [proofHex, setProofHex] = useState('');
  const [payoutAddr, setPayoutAddr] = useState('');
  const [submitState, setSubmitState] = useState({ busy: false, done: false, error: null });

  useEffect(() => {
    let mounted = true;
    getJob(id).then((res) => {
      if (!mounted) return;
      if (!res.available) { setState({ loading: false, available: false, job: null }); return; }
      setState({ loading: false, available: true, job: res.job || (res.ok === false ? null : res) });
    });
    return () => { mounted = false; };
  }, [id]);

  const refuseProof = () => {
    setSubmitState({
      busy: false,
      done: false,
      error: zkSuccessRefusal({ proof: proofHex }),
    });
  };
  const submit = async () => {
    refuseProof();
  };

  const { loading, available, job } = state;
  const bounty = job ? Number(job.bounty_sompi || 0) / 1e8 : 0;
  const jobState = (job && job.state) || 'open';
  const refunded = jobState === 'refunded';
  const stageIdx = Math.max(0, TIMELINE.indexOf(job && job.proof_verified ? (job.settled ? 'settled' : 'claimable') : jobState));

  return (
    <div className="relative max-w-4xl mx-auto px-4 sm:px-6 py-10">
      <Link to="/zk-market" className="relative z-10 inline-flex items-center gap-2 min-h-[44px] text-sm text-gray-400 light:text-slate-500 hover:text-kaspa-green mb-6">
        <ArrowLeft size={14} /> Back to the market
      </Link>

      {loading && (
        <div className="flex items-center justify-center gap-2 py-16 text-gray-400" role="status" aria-busy="true">
          <Loader2 size={16} className="animate-spin" /> Loading job
        </div>
      )}

      {!loading && available === false && (
        <div className="glass-panel rounded-2xl px-6 py-14 text-center">
          <p className="text-lg font-semibold text-white light:text-slate-900 mb-1.5">ZK Market opens soon</p>
          <p className="text-sm text-gray-300 light:text-slate-700 max-w-xl mx-auto">
            There are no jobs to show yet. Once the market opens, every job posted here gets its
            own page with the bounty, the deadline and its live status.
          </p>
        </div>
      )}

      {!loading && available === true && !job && (
        <div className="glass-panel rounded-2xl px-6 py-14 text-center">
          <p className="text-lg font-semibold text-white light:text-slate-900">No job with this id.</p>
        </div>
      )}

      {!loading && job && (
        <div className="space-y-6">
          {/* Head: what this job pays and for which circuit. */}
          <div className="glass-panel detail-hero-enhanced rounded-2xl border border-white/[0.06] overflow-hidden">
            <div className="h-[3px] w-full" aria-hidden="true" style={{ background: 'linear-gradient(90deg, transparent, #49EACB, transparent)', opacity: 0.8 }} />
            <div className="p-6">
              <div className="flex flex-wrap items-center gap-3 mb-2">
                <h1 className="text-2xl font-black text-white light:text-slate-900">Job {truncateMiddle(String(id), 10, 6)}</h1>
                <span className="inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider border-white/15 text-gray-300 light:border-slate-300 light:text-slate-600">{job.circuit_id || 'circuit'}</span>
              </div>
              <p className="text-sm text-gray-300 light:text-slate-700">
                Pays <span className="font-mono font-bold text-white light:text-slate-900">{formatKasExact(bounty)} KAS</span> to
                the first valid proof, and releases the winner's funds to their wallet in the same
                transaction. If nobody proves it by the deadline, every coin returns to whoever
                posted the job.
              </p>
              {/* Status timeline. */}
              {refunded ? (
                <p className="mt-4 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-slate-500/25 bg-slate-500/12 text-slate-400 light:bg-slate-100 light:text-slate-600 light:border-slate-300 text-[11px] font-semibold">
                  refunded: no valid proof arrived by the deadline, so bounty and fee returned to the creator
                </p>
              ) : (
              <ol className="mt-4 flex flex-wrap items-center gap-2" aria-label="Job status">
                {TIMELINE.map((step, i) => (
                  <li key={step} className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-semibold ${
                    i <= stageIdx
                      ? 'border-kaspa-green/40 bg-kaspa-green/10 text-kaspa-green light:text-emerald-700'
                      : 'border-white/10 light:border-slate-200 text-gray-500 light:text-slate-500'
                  }`}>
                    {i < stageIdx && <Check size={11} aria-hidden="true" />}
                    {step}
                  </li>
                ))}
              </ol>
              )}
            </div>
          </div>

          {/* The public statement of the job. */}
          <div className="glass-panel rounded-2xl border border-white/[0.07] light:border-slate-200 p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Fact label="Escrow address" value={job.escrow_address || job.p2sh_address} />
            <Fact label="Deploy tx" value={job.deploy_tx_id} />
            <Fact label="Verification key hash" value={job.vk_hash} />
            <Fact label="Origin covenant" value={job.origin_covenant_id} />
            {Array.isArray(job.public_inputs_hex) && job.public_inputs_hex.length > 0 && (
              <div className="sm:col-span-2">
                <div className="label-xs text-gray-400 light:text-slate-500 mb-1">Public inputs</div>
                <ul className="space-y-1">
                  {job.public_inputs_hex.map((v, i) => (
                    <li key={i} className="flex items-center gap-1 min-w-0 font-mono text-[11px] text-gray-300 light:text-slate-700">
                      <span className="text-gray-500 shrink-0">{i}</span>
                      <span className="truncate" title={v}>{v}</span>
                      <CopyButton value={v} label={`Copy public input ${i}`} size={11} />
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* Prover: submit a proof. Permissionless. */}
          <div className="glass-panel rounded-2xl border border-white/[0.07] light:border-slate-200 p-5">
            <h2 className="text-sm font-bold text-white light:text-slate-900 mb-1.5">Submit a proof</h2>
            <p className="text-[12px] text-gray-300 light:text-slate-700 leading-relaxed mb-3">
              Anyone can submit. Your proof is checked against this job's verification key before it
              is accepted, and your payout address is bound inside the proof itself, so nobody can
              redirect your bounty. Submitting settles the whole job in one transaction: you are
              paid your bounty and the winner is paid their funds at the same moment.
            </p>
            <label htmlFor="zkm-proof" className="sr-only">Proof hex</label>
            <textarea
              id="zkm-proof"
              value={proofHex}
              onChange={(e) => setProofHex(e.target.value)}
              placeholder="proof hex"
              spellCheck={false}
              rows={4}
              className="w-full rounded-lg border border-white/10 light:border-slate-200 bg-black/30 light:bg-white font-mono text-[12px] text-white light:text-slate-900 placeholder:text-gray-600 light:placeholder:text-slate-500 outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50 p-3 mb-2"
            />
            <div className="flex flex-col sm:flex-row gap-2">
              <label htmlFor="zkm-payout" className="sr-only">Prover payout address</label>
              <input
                id="zkm-payout"
                type="text"
                value={payoutAddr}
                onChange={(e) => setPayoutAddr(e.target.value)}
                placeholder="kaspa: payout address for the bounty"
                spellCheck={false}
                autoComplete="off"
                className="flex-1 min-w-0 h-11 sm:h-9 px-3 rounded-lg border border-white/10 light:border-slate-200 bg-black/30 light:bg-white font-mono text-[12px] text-white light:text-slate-900 placeholder:text-gray-600 light:placeholder:text-slate-500 outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50"
              />
              <Button size="sm" onClick={submit} disabled={submitState.busy || !proofHex.trim() || !payoutAddr.trim()} className="min-h-[44px] sm:min-h-0 gap-1.5">
                {submitState.busy ? <Loader2 size={14} className="animate-spin" /> : null} Submit proof
              </Button>
            </div>
            {submitState.error && <p className="mt-2 text-[11px] text-amber-300 light:text-amber-700">{submitState.error}</p>}
            <Button size="sm" className="mt-2 min-h-[44px]" disabled={submitState.busy || !payoutAddr.trim()} onClick={refuseProof}>Prove for this address</Button>
          </div>

          {/* Winner: nothing to do. The settlement transaction pays them directly. */}
          <div className="glass-panel rounded-2xl border border-white/[0.07] light:border-slate-200 p-5">
            <div className="flex items-center gap-2 mb-1.5">
              <KeyRound size={15} className="text-kaspa-green light:text-teal-700" aria-hidden="true" />
              <h2 className="text-sm font-bold text-white light:text-slate-900">You get paid automatically</h2>
            </div>
            <p className="text-[12px] text-gray-300 light:text-slate-700 leading-relaxed">
              There is nothing for you to claim. The transaction that pays the prover releases your
              funds to your wallet at the same time, and the covenant only accepts that transaction
              if your payout is exactly right. If nobody proves this job before the deadline, your
              bounty and fee come back to you instead.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
