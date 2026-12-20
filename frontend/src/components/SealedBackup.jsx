import { useState } from 'react';
import { downloadClaim, readClaimFile } from '../lib/studio/sealedBackup.js';

const action='min-h-11 rounded-xl border border-white/20 px-3 py-2 text-sm font-medium text-white hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-kaspa-green disabled:opacity-60';

export function ClaimFileInput({ onRead, disabled, hash, label='Open private claim file' }) {
  const [issue,warn]=useState('');
  const [busy,wait]=useState(false);
  async function check(event) {
    const file=event.target.files?.[0];
    event.target.value='';
    if(!file || busy || disabled) return;
    wait(true);
    warn('');
    try { onRead(await readClaimFile(file,hash)); }
    catch (e) { warn(e.message); }
    finally { wait(false); }
  }
  return <div>
    <label className={action+' inline-flex cursor-pointer items-center has-[:focus-visible]:outline has-[:focus-visible]:outline-kaspa-green'}>
      {busy?'Checking locally…':label}
      <input type="file" accept=".json,application/json" className="sr-only" onChange={check} disabled={disabled||busy}/>
    </label>
    {issue && <p role="alert" className="mt-2 text-sm text-amber-200">{issue}</p>}
  </div>;
}

function BackupSteps({ seal, busy }) {
  const [issue,warn]=useState('');
  const [manual,type]=useState('');
  const [revealed,reveal]=useState(false);
  function generate() {
    try { seal.generate(); }
    catch { warn('This device could not create a private claim secret. Try a supported secure browser.'); }
  }
  function save() {
    warn('');
    try { downloadClaim(seal.secret); }
    catch { warn('The download did not start. Save a separate copy by hand and check it below.'); }
  }
  if(!seal.secret) return <>
    <p>Save a claim secret before funding. Editing this payment or leaving the page clears the secret.</p>
    <button type="button" className={action} disabled={busy} onClick={generate}>Generate claim secret</button>
    {issue && <p role="alert">{issue}</p>}
  </>;
  if(seal.ready) return <>
    <p role="status">Private copy verified. Only the hash goes into the funding script.</p>
    <p>After confirmation, share the secret privately with the receiver. They also need their wallet.</p>
    <button type="button" disabled={busy} className={action} onClick={seal.clear}>Discard and start again</button>
  </>;
  return <>
    <p>Save the unencrypted file in a private place. Reopen that copy below to verify it on this device. It stays off the server.</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={action} onClick={save}>Download private copy</button>
      <ClaimFileInput onRead={seal.confirm} hash={seal.hash} label="Check saved copy"/>
    </div>
    {issue && <p role="alert">{issue}</p>}
    <details onToggle={event=>{ if (!event.currentTarget.open) reveal(false); }}>
      <summary className="min-h-11 cursor-pointer py-3">Save by hand</summary>
      <p>Use a private screen. Write down the full secret. Hide it, then enter your copy to check it.</p>
      <button type="button" className={action+' my-2'} onClick={()=>{type('');reveal(!revealed);}}>
        {revealed?'Hide secret':'Reveal secret'}
      </button>
      {revealed ? <code className="block select-all break-all text-base text-kaspa-green">{seal.secret}</code> : <>
        <label className="block">Confirm saved secret
          <input type="password" maxLength={32} autoComplete="off" autoCorrect="off" spellCheck={false} autoCapitalize="none"
            className="mb-2 block min-h-11 w-full rounded-lg bg-black/30 px-3 font-mono text-base" value={manual}
            onChange={e=>{type(e.target.value.trim().toLowerCase());warn('');}}/>
        </label>
        <button type="button" className={action} disabled={!manual} onClick={()=>{
          try { seal.confirm(manual); }
          catch { warn('Your copy does not match. Check every character before funding.'); }
        }}>Verify my copy</button>
      </>}
    </details>
  </>;
}

export default function SealedBackup({ seal, busy, address, connect }) {
  if (!seal.active) return null;
  return <section aria-label="Private claim backup" className="my-4 space-y-3 break-words border-y border-white/15 py-4 text-sm leading-relaxed text-gray-200">
    <h3 className="font-semibold text-white">Private claim backup</h3>
    {address ? <BackupSteps key={(seal.hash||'start')+String(seal.ready)} seal={seal} busy={busy}/> :
      <button type="button" className={action} disabled={busy} onClick={connect}>Connect wallet to prepare</button>}
  </section>;
}
