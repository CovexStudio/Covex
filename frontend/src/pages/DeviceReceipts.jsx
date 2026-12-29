import { useEffect, useRef, useState } from 'react';
import { readIndexedTransaction } from '../wallet/core/indexedReceipt.js';
import { pendingChain } from '../wallet/core/pendingChain.js';
import { Stamp } from './PersonalDisplay.jsx';

function Lookup({receipt, display}) {
  const {id,createdAt}=receipt;
  const [openedAt]=useState(Date.now);
  const [state,setState]=useState('idle');
  const current=useRef(null);
  useEffect(()=>()=>current.current?.abort(),[]);
  async function check() {
    if (current.current) return;
    const controller=new AbortController();
    current.current=controller;
    setState('checking');
    const timer=setTimeout(()=>controller.abort(),15000);
    try {
      const observed=await readIndexedTransaction(id,controller.signal);
      controller.signal.throwIfAborted();
      setState(await pendingChain.reconcile(id,observed)?'matched':'changed');
    } catch { setState('unknown'); }
    finally { clearTimeout(timer); current.current=null; }
  }
  const exportData={network:'mainnet',transactionId:id,recordedAt:createdAt||null};
  return <li>
    <code>{id}</code>
    {createdAt>0&&createdAt<=openedAt&&<p>Saved <Stamp display={display} at={createdAt}/></p>}
    <div role="status" aria-atomic="true">
      {state==='unknown'&&<p className="ac-soon">Still unresolved. Check your wallet history before taking another action.</p>}
      {state==='matched'&&<p>Indexed as accepted. The ID and every input match. Confirmations may still be pending.</p>}
      {state==='changed'&&<p>The saved record changed. Hide and reopen device receipts to refresh.</p>}
    </div>
    <div className="ac-line">
      {state!=='matched'&&state!=='changed'&&<button type="button" disabled={state==='checking'} onClick={check}>
        {state==='checking'?'Checking':'Check transaction'}
      </button>}
      <a download={'covex-'+id+'.json'} href={'data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(exportData))}>Save ID</a>
    </div>
  </li>;
}

// Never infer ownership of an old, unbound transaction from the current wallet.
// A key change unmounts the list, hides its IDs and cancels outstanding reads.
export default function DeviceReceipts({display,address}) {
  return <section className="ac-card ac-receipts">
    <h2>Unresolved transactions</h2>
    <p>Check the original transaction before sending again. Opening a list is local.</p>
    {address && <ReceiptList key={address} display={display} address={address}/>}
    <p>Device receipts have no verified account link and may belong to another wallet used here.</p>
    <ReceiptList display={display} address={null}/>
  </section>;
}

function ReceiptList({display,address}) {
  const control=address?'ac-personal-history':'ac-history';
  const [history,setHistory]=useState(null);
  function toggle() {
    if (history) return setHistory(null);
    try { setHistory({rows:pendingChain.unresolved(address)}); }
    catch { setHistory({error:true}); }
  }
  return <>
    <button type="button" onClick={toggle} aria-expanded={!!history} aria-controls={control}>
      {history?'Hide':'Show'} {address?'account receipts':'device receipts'}
    </button>
    <div id={control}>
      {history?.error&&<p role="alert">Cannot verify the payment journal. Check browser storage and your wallet history before sending.</p>}
      {history?.rows?.length===0&&<p role="status">No unresolved receipts in this list. Check other devices and wallets separately.</p>}
      {history?.rows?.length>0&&<>
        <p>Check transaction sends the selected ID to api.kaspa.org. The public indexer sees your IP address. This lookup cannot resend a payment.</p>
        <ol>{history.rows.map(receipt=><Lookup key={receipt.id} receipt={receipt} display={display}/>)}</ol>
      </>}
    </div>
  </>;
}
