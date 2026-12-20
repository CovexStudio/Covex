import { useId, useLayoutEffect, useRef, useState } from 'react';
import { boardFromFile, currentRecords, deviceBackup, downloadDrawFile, importDrawRecords, legacyBackup, privateFile, readDrawRecords } from '../lib/ticketRecovery.js';

// The dialog receives actions, not the reveal, its digest, or signed bytes.
export function TicketProtection({ prompt }) {
  const dialog=useRef(null);
  const title=useId();
  const [notice,setNotice] = useState('');
  const [downloaded,setDownloaded] = useState(false);
  useLayoutEffect(() => {
    const node=dialog.current;
    node.showModal();
    return () => node.close();
  }, []);
  const { cancel, proceed, persist, exportOne, explanation, heading }=prompt;
  return <dialog aria-labelledby={title} ref={dialog} onCancel={e=>{ e.preventDefault(); cancel(); }}
    className="m-auto w-[min(94vw,420px)] max-h-[90dvh] overflow-y-auto rounded-2xl bg-[#141719] p-5 text-left text-white backdrop:bg-black/70">
    <h2 id={title} className="text-xl font-semibold">{heading}</h2>
    <p className="mt-3 text-sm leading-6 text-zinc-200">{explanation}</p>
    {persist && <p className="mt-2 text-sm leading-6 text-zinc-300">Save this private reveal before signing. Keep it separate from the public kit. Files and browser storage are unencrypted. Anyone with access to this profile can read a device copy. A backup does not mean the transaction went through.</p>}
    {notice && <p role="alert" className="mt-3 text-sm text-amber-200">{notice}</p>}
    <div className="mt-5 grid gap-2">
      {persist && <>
        <button type="button" className="min-h-11 rounded-xl border border-white/30" onClick={()=>{
          if (!exportOne()) return setNotice('Could not start the download. Check file permissions before continuing.');
          setNotice('Check your downloads. Continue only after you have the file.');
          setDownloaded(true);
        }}>Download private backup</button>
        <button type="button" className="min-h-11 rounded-xl border border-white/30" onClick={()=>{
          if (!persist()) setNotice('Browser storage is unavailable or the existing record differs. Download the private file instead.');
        }}>Save on this device and continue</button>
      </>}
      {(!persist || downloaded) && <button type="button" className="min-h-11 rounded-xl bg-teal-300 text-black" onClick={proceed}>
        {persist ? 'I have the file. Continue' : 'Review in Covex Wallet'}
      </button>}
      <button type="button" autoFocus className="min-h-11 rounded-xl text-zinc-100" onClick={cancel}>Cancel</button>
    </div>
  </dialog>;
}

export function TicketRecovery({ family, kit, codec, records, importLocal, disabled, restore }) {
  const [notice,setNotice]=useState('');
  const pending=useRef(null);
  useLayoutEffect(()=>()=>{pending.current=null;},[kit,disabled]);
  function save() {
    try {
      const current = [...readDrawRecords(family,kit), ...records].filter(row => row.family === family);
      // Revalidate against this exact board, so a newer or competing draw
      // cannot be accidentally included in the exported file.
      const matches=currentRecords(family,kit,current);
      if (!matches.length) throw new Error();
      downloadDrawFile(privateFile(matches));
      setNotice('Private download requested. Check your downloads and keep it offline.');
    } catch { setNotice('No matching records are available here. Check your offline files or the original browser profile.'); }
  }
  async function load(e) {
    const files=[...e.target.files];
    e.target.value='';
    if (!files.length || disabled) return;
    const token={};
    pending.current=token;
    try {
      if (files.length > 51 || files.reduce((total,file)=>total+file.size,0) > 4000000) throw new Error();
      const items=[];
      let source='';
      for (const file of files) {
        const data=await file.text();
        if (pending.current!==token) return;
        if (!kit && !source && restore) source=boardFromFile(data,family,codec);
        items.push(...importDrawRecords(data,family,kit || JSON.parse(source)));
      }
      if (source) restore(source);
      importLocal(items);
      setNotice('Matching records loaded for this draw in this tab only.');
    } catch { setNotice('Could not match the files. Select private draw backups for this board, up to 4 MB total.'); }
  }
  return <details className="rk-booth" style={{ marginTop:'1rem' }}>
    <summary className="cursor-pointer py-3">Private draw backups</summary>
    <p className="rk-hint">Backups contain unencrypted draw secrets. Keep files offline. Import files for this board, or clear a standalone kit to restore one round. Never share an entire backup. The legacy export preserves older local records from this game, including unrelated rounds. No wallet access is required.</p>
    <div className="rk-actions" style={{ flexWrap:'wrap' }}>
      <button type="button" disabled={!kit} className="rk-btn rk-btn-line" onClick={save}>Download this board’s backups</button>
      <button type="button" className="rk-btn rk-btn-line" onClick={()=>{
        try { downloadDrawFile(deviceBackup(family)); setNotice('Private download requested for all saved rounds of this game.'); }
        catch { setNotice('No saved rounds were accessible in this browser profile.'); }
      }}>Download all saved rounds</button>
      <button type="button" className="rk-btn rk-btn-line" onClick={()=>{
        try { downloadDrawFile(legacyBackup(family)); setNotice('Legacy download requested. Keep this file private.'); }
        catch { setNotice('No older records were accessible. Try the original browser profile.'); }
      }}>Download legacy backups</button>
    </div>
    <label className="rk-hint">Import private backups
      <input type="file" accept=".json,application/json" multiple disabled={(!kit && !restore) || disabled} onChange={load} />
    </label>
    {notice && <p role="status" className="rk-status">{notice}</p>}
  </details>;
}
