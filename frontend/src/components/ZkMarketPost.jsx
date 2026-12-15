import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2 } from '../lib/routeIcons.js';
import { Button } from './ui/Button';
import { useWallet, getCurrentNetwork } from './WalletContext';
import { toast } from './ToastContext';
import { apiUrl } from '../lib/apiBase';
import { createJob, MARKET_FEE_KAS } from '../lib/zkmarket/jobsApi';

const CSV_DAA = 432000;

export default function ZkMarketPost({ onPosted }) {
  const { address, signCovenantDeploy, canSignCovenant, covenantSignReason, networkMismatch } = useWallet();
  const network = getCurrentNetwork() || 'mainnet';
  const nav = useNavigate();
  const [bounty, setBounty] = useState('1');
  const [busy, setBusy] = useState(false);

  const post = async () => {
    if (!address) { toast.error('Connect Covex Wallet to sign a mainnet lock.'); return; }
    if (networkMismatch) { toast.error('Kaspa only.'); return; }
    if (!canSignCovenant) { toast.error(covenantSignReason || 'This wallet cannot sign a covenant lock.'); return; }
    const kas = Number(bounty);
    if (!Number.isFinite(kas) || kas < 1) { toast.error('Bounty at least 1 KAS.'); return; }
    setBusy(true);
    try {
      const circ = await fetch(apiUrl('/zkmarket/circuit')).then((r) => r.json());
      if (!circ.ok || !circ.vk_hex) throw new Error(circ.error || 'Circuit key unavailable.');
      const grothFeeKas = 0.5;
      const stakeKas = kas + MARKET_FEE_KAS + grothFeeKas;
      const spec = {
        kind: 'zk_market_escrow',
        vk_hex: circ.vk_hex,
        public_inputs_hex: [],
        lock_daa: CSV_DAA,
        fee_sompi: 50000000,
      };
      const prep = await fetch(apiUrl('/covenant/p2sh/prepare-deploy'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          network,
          deployer_addr: address,
          stake_kas: stakeKas,
          redeem: spec,
        }),
      }).then((r) => r.json());
      if (!prep.success) throw new Error(prep.error || 'prepare-deploy refused');
      const signed = await signCovenantDeploy(prep.deploy_plan, {
        intendedDest: prep.p2sh_address,
        deployerAddress: address,
      });
      const sub = await fetch(apiUrl('/covenant/p2sh/submit-deploy'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: prep.session_id, signatures: signed.signatures }),
      }).then((r) => r.json());
      if (!sub.success) throw new Error(sub.error || 'broadcast refused');
      const tx = sub.deploy_tx_id || sub.txid;
      const job = await createJob({
        network,
        deploy_tx_id: tx,
        circuit_id: circ.circuit_id,
      });
      if (!job.available) throw new Error('Job API unavailable.');
      if (job.ok === false) throw new Error(job.error || 'Job register refused.');
      toast.success('Bounty locked. Job is open.');
      onPosted && onPosted();
      const id = (job.job && (job.job.id || job.job.deploy_tx_id)) || tx;
      nav(`/zk-market/job/${encodeURIComponent(id)}`);
    } catch (e) {
      toast.error(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="glass-panel rounded-2xl p-5 mb-8 space-y-3">
      <h2 className="text-sm font-bold text-white">Post a bounty</h2>
      <p className="text-[12px] text-gray-300 leading-relaxed">
        Send a bounty plus a {MARKET_FEE_KAS} KAS market fee. The first valid Groth16 proof
        of the payout-binding circuit wins. If nobody proves, CSV refunds you.
      </p>
      <label className="block text-[11px] text-gray-400">
        Bounty (KAS)
        <input
          value={bounty}
          onChange={(e) => setBounty(e.target.value)}
          inputMode="decimal"
          className="mt-1 w-full rounded-xl bg-black/40 border border-white/10 px-3 py-2 text-white"
        />
      </label>
      <Button type="button" disabled={busy} onClick={post} className="w-full min-h-[44px]">
        {busy ? <Loader2 size={14} className="animate-spin" /> : null}
        {busy ? ' Sending…' : `Send ${Number(bounty) + MARKET_FEE_KAS || '?'} KAS and open the job`}
      </Button>
    </div>
  );
}
