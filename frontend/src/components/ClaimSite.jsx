import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { claimLockAddress, claimRedeemHex, claimScriptId, claimTxId, loadClaimSite } from '../lib/claimSite.js';
import { saveExternalClaimPage } from '../lib/covenantPage.js';
import { ChainId } from './ChainId.jsx';
import { claimStudioAllowed } from '../lib/claimStudioGate.js';
import { useWallet } from './WalletContext.jsx';


/**
 * A page for a lock that already exists. The spend control stays above this form.
 * Opening the builder does not submit and does not send KAS.
 */
export default function ClaimSite({ tx = '', redeemHex = '' }) {
  const navigate = useNavigate();
  const { address: walletAddress } = useWallet();
  const [checking, setChecking] = useState(false);
  const id = claimTxId(tx);
  const redeem = claimRedeemHex(redeemHex);
  const address = claimLockAddress(redeem);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    const scriptId = claimScriptId(redeem);
    const saved = (id && loadClaimSite(id)) || (scriptId && loadClaimSite(scriptId)) || null;
    if (!saved) return;
    setName(saved.name || '');
    setDescription(saved.description || '');
  }, [id, redeem]);

  function keep(verified = false) {
    const stored = saveExternalClaimPage({ tx, name, description, redeemHex, verified });
    if (!stored.ok) {
      setNote(stored.reason);
      return null;
    }
    setNote('Saved on this device. There is no account.');
    return stored;
  }

  return (
    <section className="relative z-10 rounded-2xl border border-white/10 bg-[#0c0e14] p-5 sm:p-6" data-testid="claim-site" aria-label="Page for this lock">
      <h2 className="text-[1.15rem] font-semibold text-white light:text-slate-900">Page for this lock</h2>
      <p className="mt-2 text-[14px] leading-6 text-[#f7f8fa] light:text-slate-700">
        A covenant made anywhere Kaspa accepts can have a page. Paste the redeem above. A funding transaction id ties this page to that coin. Without that id, the page uses the redeem hash.
        The page stays on this device. Copy page off this device writes a layout file. There is no account.
        Spending the coin is the button above.
      </p>
      {address ? (
        <div className="mt-3 space-y-2" data-testid="claim-lock-address">
          <ChainId value={address} kind="address" />
          <p className="text-[13px] leading-6 text-[#f7f8fa]">Sending KAS to this address locks it to the script.</p>
        </div>
      ) : (
        <p className="mt-3 text-[13px] leading-6 text-[#f7f8fa]" data-testid="claim-lock-address">
          Paste the redeem above to show the lock address.
        </p>
      )}
      <label className="mt-4 block">
        <span className="text-xs text-[#f7f8fa]">Page name</span>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          aria-label="Page name"
          maxLength={80}
          className="mt-1 min-h-11 w-full rounded-xl border border-white/15 bg-[#10131a] px-3 py-2 text-[14px] text-[#f7f8fa]"
        />
      </label>
      <label className="mt-3 block">
        <span className="text-xs text-[#f7f8fa]">What a visitor should know</span>
        <textarea
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          aria-label="What a visitor should know"
          maxLength={400}
          className="mt-1 h-20 w-full resize-y rounded-xl border border-white/15 bg-[#10131a] px-3 py-2 text-[14px] text-[#f7f8fa]"
        />
      </label>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" onClick={() => keep(false)} className="inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-white">
          Save on this device
        </button>
        <button
          type="button"
          disabled={checking}
          onClick={async () => {
            setChecking(true);
            const gate = await claimStudioAllowed(id, walletAddress);
            setChecking(false);
            if (!gate.ok) { setNote(gate.reason); return; }
            const stored = keep(true);
            if (stored) navigate(`/covenant/${stored.id}/studio?device=1`);
          }}
          className="inline-flex min-h-11 items-center rounded-full bg-[#49eacb] px-4 text-[13px] font-bold text-black"
        >
          Open in Studio
        </button>
      </div>
      {note ? <p className="mt-3 text-[13px] leading-5 text-[#f7f8fa]" role="status">{note}</p> : null}
    </section>
  );
}
