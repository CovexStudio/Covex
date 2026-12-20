import { useLayoutEffect, useRef, useState } from 'react';
import { useWallet } from './WalletContext';

/** A page update is a new permission. Mounting this control never opens a wallet. */
export default function PageLockUpdate({ pageId, proposal, publish }) {
  const { address, signMessage, prepareWalletWindow, networkMismatch } = useWallet();
  const id = String(pageId || '').split(':')[0].toLowerCase();
  if (!proposal || !proposal.lock || proposal.page !== id || !/^[a-f0-9]{64}$/.test(id)) return null;
  const { signer, lock } = proposal;
  const eligible = address === signer && !networkMismatch && typeof signMessage === 'function';
  return (
    <PageChange
      key={[id, address, signer, lock.tx_id, lock.address, JSON.stringify(lock.kit), eligible].join(':')}
      {...{ eligible, id, signer, lock, signMessage, prepareWalletWindow, publish }}
    />
  );
}

function PageChange({ eligible, id, signer, lock, signMessage, prepareWalletWindow, publish }) {
  const [stage, setStage] = useState('idle');
  const [reason, setReason] = useState('');
  const [version, setVersion] = useState(null);
  const pending = useRef(null);
  // Cancel at unmount commit, before a late wallet reply can publish for a previous account.
  useLayoutEffect(() => () => { pending.current?.abort(); }, []);

  async function approve() {
    if (!eligible || pending.current || stage === 'done') return;
    const request = new AbortController();
    pending.current = request;
    setReason('');
    setStage('pending');
    try {
      const receipt = await publish({
        covenantId: id, address: signer, liveLock: lock, signMessage, prepareWalletWindow, signal: request.signal,
      });
      if (!request.signal.aborted) {
        setVersion(receipt.revision);
        setStage('done');
      }
    } catch (e) {
      if (!request.signal.aborted) {
        setReason(e.message || 'Check the event before trying the page update again.');
        setStage('idle');
      }
    } finally { if (pending.current === request) pending.current = null; }
  }

  return (
    <section className="mx-auto my-3 w-full min-w-0 max-w-xl rounded-xl bg-[#12191e] p-4 text-left text-sm text-[#edf5f5]" aria-label="Public page update">
      <strong>{stage === 'done' ? 'Event page updated' : 'Link this event to the new coin'}</strong>
      <p className="my-1 leading-relaxed text-[#b8c5cb]">
        {stage === 'done' ? 'The event page now links to this transaction. Check its confirmation separately.'
          : 'This optional signature publishes the transaction and its public lock details. It moves no funds.'}
      </p>
      <a className="block break-all font-mono text-xs leading-relaxed text-[#64ead2] underline" href={'/covenant/' + lock.tx_id}>{lock.tx_id}</a>
      <details className="my-1">
        <summary className="min-h-11 cursor-pointer py-3">Public lock details</summary>
        <dl className="grid gap-1 break-all pb-2 [grid-template-columns:minmax(0,1fr)]">
          <dt>Approving account</dt><dd className="font-mono text-xs">{signer}</dd>
          <dt>New lock address</dt><dd className="font-mono text-xs">{lock.address}</dd>
          <dt>Redeem script</dt><dd className="font-mono text-xs">{lock.redeem_script_hex}</dd>
          {lock.kit && <><dt>Public ticket board</dt><dd className="font-mono text-xs">{JSON.stringify(lock.kit)}</dd></>}
        </dl>
      </details>
      {stage !== 'done' && (eligible ? (
        <button type="button" className="mt-3 min-h-11 rounded-xl bg-[#49eacb] px-4 font-semibold text-[#07080c] disabled:opacity-70"
          disabled={stage === 'pending'} onClick={approve}>
          {stage === 'pending' ? 'Waiting for page approval…' : 'Review page update'}
        </button>
      ) : <p className="mt-2">Reconnect the funding account on the same network to update this page.</p>)}
      {stage === 'pending' && <button type="button" className="ml-1 min-h-11 px-3 underline"
        onClick={() => {
          pending.current?.abort();
          pending.current = null;
          setStage('idle');
          setReason('Stopped waiting. Check the published version before requesting another review.');
        }}>Cancel</button>}
      <div role="status" className="break-words">{version ? 'Published revision ' + version : reason}</div>
    </section>
  );
}
