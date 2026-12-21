import { useState } from 'react';
import { opcodeSuffix } from '../lib/opcodeChoices.js';
import { fragmentHex, resolveKaspaScript } from '../lib/opcodeScript.js';

export default function RawInstruction({row,raw,apply,cancel}) {
  const [start] = useState(raw);
  const [payload,edit] = useState('');
  const push = row.byte >= 1 && row.byte <= 78;
  const instruction = push ? {...row.fragment,payload:payload.trim()} : row.fragment;
  const stale = start.source!==raw.source || start.project!==raw.project;
  const result = stale ? {error:'Script or project changed. Close and reopen this instruction.'} : opcodeSuffix(raw.source,instruction);
  const next = !result.error && resolveKaspaScript(raw.source+result.suffix);
  const error = result.error || next.error;
  return <section className="oa-raw" aria-label="Configure Raw script" onKeyDown={e=>{
    if (e.key==='Escape' && !e.isComposing) {e.preventDefault();e.stopPropagation();cancel();}
  }}>
    <p>{row.text}</p>
    {push && <label>Data in hex
      <input value={payload} autoComplete="off" autoCapitalize="off" spellCheck={false}
        onChange={e=>edit(e.target.value)} placeholder={row.byte<=75?row.byte*2+' hex digits':'Complete bytes'}/>
    </label>}
    {error ? <p role="status">{error}</p> : <>
      <pre aria-label="Instruction bytes" tabIndex={0}>{result.hex||fragmentHex(row.fragment)}</pre>
      {result.nonminimal && <p>This length uses a nonminimal push. Check the execution flags before using it.</p>}
      <details><summary>Resulting script</summary><pre tabIndex={0}>{raw.source+result.suffix}</pre></details>
    </>}
    <div><button type="button" onClick={cancel}>Cancel</button>
      <button type="button" className="oa-insert" disabled={!!error} onClick={()=>apply(instruction)}>Insert into terminal</button></div>
  </section>;
}
