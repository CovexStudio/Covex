import { useState } from 'react';
import { previewScript } from '../lib/designEvidence.js';
import './designEvidence.css';

const names = { script: 'Script identity', outputs: 'Unspent outputs', record: 'Claim record' };
const utc = ms => new Date(ms).toISOString().slice(0,19).replace('T',' ') + ' UTC';

function Script({script}) {
  return <dl>
    <div><dt>Redeem script</dt><dd>{script.bytes} {script.bytes===1?'byte':'bytes'}</dd></div>
    <div><dt>BLAKE2b-256</dt><dd><code>{script.hash}</code></dd></div>
    {script.address&&<div><dt>Mainnet P2SH address</dt><dd><code>{script.address}</code></dd></div>}
  </dl>;
}

function OutputList({rows}) {
  const size=5;
  const [offset,setOffset]=useState(0);
  const start=offset<rows.length?offset:0;
  if (!rows.length) return <p>No unspent outputs were returned at this address.</p>;
  return <details>
    <summary>Inspect {rows.length} {rows.length===1?'output':'outputs'}</summary>
    <ol start={start+1}>
      {rows.slice(start,start+size).map(row=><li key={row.outpoint}>
        <strong>{row.amount}</strong>
        <code>{row.outpoint}</code>
      </li>)}
    </ol>
    {rows.length>size&&<nav aria-label="Output pages">
      <button type="button" disabled={!start} onClick={()=>setOffset(start-size)}>Previous</button>
      <span role="status">{start+1} to {Math.min(start+size,rows.length)} of {rows.length}</span>
      <button type="button" disabled={start+size>=rows.length} onClick={()=>setOffset(start+size)}>Next</button>
    </nav>}
  </details>;
}

function Preview({type,stage,redeem}) {
  const script=type==='script'&&previewScript(redeem);
  return <>
    <p>Design preview · {stage || 'Draft'}</p>
    {type==='script'&& (script?<><Script script={script}/><p>Calculated from this draft. Check the published page for the current script.</p></>:
      <p>Compile this draft to see the script hash and size.</p>)}
    {type==='outputs'&&<p>On a claimed page, a node reading supplies the amount and transaction outputs. No balance is available in preview.</p>}
    {type==='record'&&<p>The original claim can supply a timestamp and one recorded output. This preview has no claim history.</p>}
  </>;
}

function Published({type,evidence}) {
  if (type==='record') {
    const row=evidence?.record;
    return row?<><p>Covex claim record · {utc(row.at)}</p>
      <dl>
        <div><dt>One output at claim time</dt><dd>{row.amount}</dd></div>
        <div><dt>Transaction ID and index</dt><dd><code>{row.outpoint}</code></dd></div>
        <div><dt>Claimed mainnet address</dt><dd><code>{row.address}</code></dd></div>
      </dl>
      <p>This snapshot does not establish when the covenant began or whether this output remains unspent.</p>
    </>:<p>The claim record has no usable historical output.</p>;
  }
  if (type==='script'&&evidence?.current) {
    return <><p>Covex claim · Address and script hash match</p><Script script={evidence.current}/>
      <p>This check covers the script bytes. Review its rules separately before signing.</p></>;
  }
  if (!evidence?.rows) return <p role="status">{evidence?.issue || 'Current claim evidence is unavailable.'}</p>;
  return <>
    <p>Kaspa node via Covex · Received {utc(evidence.receivedAt)}</p>
    <strong className="ds-evidence-amount">{evidence.amount}</strong>
    <p>Total at this mainnet address. Several contracts can share one address.</p>
    <code>{evidence.current.address}</code>
    <OutputList key={evidence.current.hash} rows={evidence.rows}/>
  </>;
}

export default function DesignEvidence({type,title,preview,stage,redeem,evidence,index}) {
  return <section className="ds-panel ds-evidence" aria-label={names[type]}
    data-testid={'ds-'+type} data-design-layer={preview?index:undefined}>
    <h2 className="ds-h2">{names[type]}</h2>
    {title&&title!==names[type]&&<p className="ds-evidence-caption">Creator note · {title}</p>}
    {preview?<Preview type={type} stage={stage} redeem={redeem}/>:<Published type={type} evidence={evidence}/>}
  </section>;
}
