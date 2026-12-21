import { OBSERVER_LIMIT } from '../lib/observerCondition.js';

export default function ObservationFields({value,change,creating}) {
  const update=key=>e=>change({...value,[key]:e.target.value});
  const keys=(value.providers??'').split('\n');
  const setKeys=(next)=>change({...value,pasteError:false, providers:next.join('\n')});
  return <>
    <label>Event ID<input value={value.event||''} onChange={update('event')} spellCheck={false} autoComplete="off" autoCapitalize="off"/></label>
    <label>Expected outcome<input value={value.outcome||''} onChange={update('outcome')} spellCheck={false} autoComplete="off" autoCapitalize="off"/></label>
    {keys.map((key,i)=><div className="oa-key" key={i}>
      <label>Provider {i+1} public key
        <input value={key} placeholder="64 hex characters" spellCheck={false} autoComplete="off" autoCapitalize="off"
          onChange={e=>setKeys(keys.map((k,j)=>i===j?e.target.value:k))}
          onPaste={e=>{
            const text=e.clipboardData.getData('text/plain').trim();
            if (!/[\n,]/.test(text)) return;
            e.preventDefault();
            const pasted=text.split(/\r?\n|,/).map(k=>k.trim());
            if (pasted.length+keys.length-1>OBSERVER_LIMIT) {
              change({...value,pasteError:true});return;
            }
            change({...value,pasteError:false,providers:[...keys.slice(0,i),...pasted,...keys.slice(i+1)].join('\n')});
          }}/>
      </label>
      {keys.length>1 && <button type="button" aria-label={'Remove provider '+(i+1)}
        onClick={()=>setKeys(keys.filter((_,j)=>i!==j))}>Remove</button>}
    </div>)}
    {value.pasteError&&<p role="alert">Paste up to {OBSERVER_LIMIT} providers in total.</p>}
    {keys.length<OBSERVER_LIMIT && <button className="oa-add" type="button" onClick={()=>setKeys([...keys,''])}>Add provider</button>}
    {(keys.length>1||value.required) && <label>Signatures required
      <select value={value.required||''} onChange={update('required')}>
        <option value="">All providers</option>
        {[1,2].filter(i=>i<keys.length||i===Number(value.required)).map(i=><option key={i} value={i} disabled={i>keys.length}>{i} of {keys.length}</option>)}
      </select>
    </label>}
    <details open={value.fallback||undefined}>
      <summary>Message context{creating?' and recovery':''}</summary>
      <label>Contract reference (optional)
        <input value={value.context??''} onChange={update('context')} autoCapitalize="off" autoComplete="off" spellCheck={false}/>
      </label>
      <p>A unique reference separates signed messages. Reusing the same message allows replay.</p>
      {creating&&<>
        <label className="oa-check"><input type="checkbox" checked={!!value.fallback} onChange={e=>change({...value,fallback:e.target.checked})}/>Allow a timed recovery key</label>
        {value.fallback&&<>
          <label>Recovery public key<input value={value.recoveryKey??''} onChange={update('recoveryKey')} placeholder="64 hex characters" spellCheck={false} autoComplete="off" autoCapitalize="off"/></label>
          <label>Recovery DAA score<input inputMode="numeric" value={value.recoveryDaa??''} onChange={update('recoveryDaa')}/></label>
          <p>At this score the recovery key can spend without an observation or the original owner. The signed branch stays active.</p>
        </>}
      </>}
    </details>
    <p>Signatures can be reused. The observation sets no expiry or payment destination.</p>
  </>;
}
