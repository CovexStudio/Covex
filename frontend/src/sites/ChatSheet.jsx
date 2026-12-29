import { useDialog } from '../lib/useDialog.js';
import { useEffect, useMemo, useState } from 'react';
import SheetClose from './SheetClose.jsx';
import { ChainId } from '../components/ChainId.jsx';
import { kas } from '../lib/platform/txSign.js';
import { chatIdbStore } from '../lib/platform/chat/keys.js';
import { chatApi, chatAddress } from '../lib/platform/chat/net.js';
import { chatKeySummaries, chatLabel } from '../lib/platform/chat/review.js';

const TITLE = {
  setup:'Turn on chat for this event', topup:'Top up your chat key',
  sweep:'Return chat funds', forget:'Remove this chat key?', send:'Review message',
};

export function ChatSheet({ ask, onAnswer }) {
  const dialog = useDialog({ open:true, onClose:() => onAnswer(false), focusContainer:true });
  const { kind, info, project } = ask;
  const sending = kind === 'send';
  const spending = sending || kind === 'sweep';
  const removing = kind === 'forget';
  return (
    <div ref={dialog} className="ps-sheet-back" role="dialog" aria-modal="true" aria-labelledby="ps-chat-title">
      <div className="ps-sheet ps-chat-review">
        <SheetClose onClose={() => onAnswer(false)} label="Close and decline" />
        <h2 id="ps-chat-title" className="ps-sheet-title">{TITLE[kind]}</h2>
        <p><bdi>{project}</bdi></p>
        <p className="ps-fine">Room <bdi>{info.room}</bdi> · Seat <bdi>{info.seat}</bdi></p>
        {kind === 'setup' && <>
          <p>Covex stores the chat key in this browser. Your wallet will ask you to link the key to your account, then review a transfer of {kas(info.fund_sompi)} plus the network fee.</p>
          <p className="ps-fine">You review each message here and in your wallet. Messages cost about {kas(info.cost.per_message_sompi)} each. The event interface sees your text. Open messages are public. Direct messages are encrypted before publication.</p>
        </>}
        {kind === 'topup' && <p>Transfer {kas(info.fund_sompi)} to this chat key. Your wallet will show the network fee before you sign.</p>}
        {sending && <>
          <p>{info.open ? 'Anyone can read this message on Kaspa.' : 'Direct message. The event interface sees this text before encryption. The transaction remains public.'}</p>
          <blockquote dir="auto">{info.text}</blockquote>
        </>}
        {removing && <p>Removing this key from this browser cannot be undone. You may lose access to earlier direct messages and future payments to this address. Keep a recovery copy before continuing.</p>}
        {(info.from || spending) && <dl>
          {spending && <>
            <dt>Chat balance before</dt><dd>{kas(info.balance_sompi)}</dd>
            {kind === 'sweep' && <><dt>Wallet receives</dt><dd>{kas(info.amount_sompi)}</dd></>}
            <dt>Network fee</dt><dd>{kas(info.fee_sompi)}</dd>
            <dt>Chat balance after</dt><dd>{kas(info.remaining_sompi)}</dd>
          </>}
          {info.from && <><dt>Chat address</dt><dd dir="ltr">{info.from}</dd></>}
          {info.to && <><dt>{sending ? 'Recipient' : 'Your wallet'}</dt><dd dir="ltr">{info.to}</dd></>}
          {sending && !info.open && <><dt>Recipient chat key</dt><dd dir="ltr">{info.recipient}</dd></>}
        </dl>}
        {spending && <p className="ps-fine">Approving in Covex Wallet authorizes this chat transaction on Kaspa mainnet. The browser will submit it after approval.</p>}
        <div className="ps-sheet-actions">
          <button type="button" className="cs-btn cs-btn-ghost" onClick={() => onAnswer(false)}>Decline</button>
          <button type="button" className="cs-btn" onClick={() => onAnswer(true)}>{removing ? 'Remove this key' : 'Continue to Covex Wallet'}</button>
        </div>
      </div>
    </div>
  );
}

export function ChatKeys({ projectId, viewer, onSweep, onCheckReturn, keyStore, recoveryOnly = false }) {
  const store = useMemo(() => keyStore || chatIdbStore(), [keyStore]);
  const api = useMemo(() => chatApi(projectId), [projectId]);
  const [inventory,setInventory] = useState(null);
  const [revision,reload] = useState(0);
  const [pending,setPending] = useState(false);
  const [note,setNote] = useState('');
  useEffect(()=>{
    let active=true;
    async function read(){
      const usage=recoveryOnly ? null : api.summary().catch(()=>null);
      try {
        const rows=await chatKeySummaries(projectId,store,api,viewer);
        // A public count is optional. Local recovery must work even when
        // the summary endpoint never responds.
        const summary=rows.length ? null : await usage;
        if(active)setInventory({rows,viewer,used:summary?.messages>0 || summary?.links>0,projectId});
      } catch {
        if(active)setInventory({rows:[],viewer,error:'Chat keys could not be read on this device.',projectId});
      }
    }
    read();
    return ()=>{active=false;};
  },[projectId,store,api,revision,viewer,recoveryOnly]);
  if(inventory?.projectId!==projectId || inventory.viewer!==viewer)return recoveryOnly
    ? <p className="ps-fine" role="status">Checking this device for chat keys…</p> : null;
  const {rows,used,error}=inventory;
  if(!rows.length && !used && !error)return recoveryOnly
    ? <p className="ps-fine" role="status">No matching chat keys were found in this browser.</p> : null;
  const recover=async row=>{
    if(pending)return;
    setNote('');
    setPending(true);
    try {
      const request={room:row.room,seat:row.seat,xonly:row.xonly};
      if(row.returnId){
        await onCheckReturn({...request,txid:row.returnId});
        setNote('The indexed transaction matches the return to your wallet.');
        return;
      }
      const result=await onSweep(request);
      setNote(result.txid ? 'Return submitted for '+kas(result.swept_sompi)+'. Check the wallet for confirmation.' : 'No confirmed funds to return.');
    } catch (e) { setNote(String(e?.message || e).slice(0,240)); }
    finally { setPending(false); reload(v=>v+1); }
  };
  return (
    <article className="ed-card">
      <h4 className="ed-h4">Chat on Kaspa</h4>
      <p className="ps-fine">Each message pays a network fee from a separate chat key. Anyone can read open messages. The event interface sees direct messages before encryption.</p>
      {rows.map(r=><div key={r.xonly} className="ps-item">
        <div className="ps-item-name">Room <bdi>{chatLabel(r.room)}</bdi> · Seat <bdi>{chatLabel(r.seat)}</bdi></div>
        <ChainId value={chatAddress(r.xonly)} label="Chat key" />
        {r.unindexedBind && <p role="status">The chat key link is unconfirmed. Do not fund it again. Check the balance and return the funds to your wallet.</p>}
        <span className="ps-fine">{r.balance===null ? 'Balance unavailable' : kas(r.balance)}</span>
        {r.returnId && <>
          <p className="ps-fine">A previous return is unresolved. Check its public transaction ID with the Kaspa indexer before trying again.</p>
          <ChainId value={r.returnId} label="Return transaction" />
          <button type="button" className="cxd-terminal-link" disabled={pending} onClick={()=>recover(r)}>Check previous return</button>
        </>}
        {r.blocked && <p role="status">Review account receipts in <a className="ed-link" href="/activity">Activity</a> and refresh this balance before signing.</p>}
        {r.balance>0n && !r.blocked && r.linked && <button type="button" className="cxd-terminal-link" aria-disabled={pending} aria-busy={pending} onClick={event=>{event.currentTarget.focus();recover(r);}}>Review return to wallet</button>}
      </div>)}
      {error && <p role="status">{error}</p>}
      {(error || rows.length>0) && <button type="button" className="cxd-terminal-link" disabled={pending} onClick={()=>reload(v=>v+1)}>Refresh chat balances</button>}
      {note && <p className="ps-fine" role="status">{note}</p>}
    </article>
  );
}
