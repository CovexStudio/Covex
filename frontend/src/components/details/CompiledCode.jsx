// The compiled code of one covenant script, as Kaspa runs it: size, compiler, hash, the hex with
// Copy and Download, and the opcode listing. Display only; it reads nothing and sends nothing.
import { useMemo } from 'react';
import OpcodeListing from '../OpcodeListing.jsx';
import { listOpcodes, listingText } from '../../lib/opcodeListing.js';
import { ChainId } from '../ChainId.jsx';

export const SILVERC_PIN = '1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f';

function save(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export default function CompiledCode({ hex, name = 'script', compiler = SILVERC_PIN, hash = '', hashLabel = 'Code hash', note = '', entryNames = [], collapsed = false, hashOneLine = false }) {
  const h = String(hex || '').toLowerCase();
  const listing = useMemo(() => listOpcodes(h), [h]);
  if (!h || !listing) return null;
  const file = String(name).replace(/[^\w.-]+/g, '_') || 'script';
  return (
    <div className="cxc" data-compiled-code="1">
      <dl className="cxc-facts">
        <div><dt>Size</dt><dd>{listing.bytes.toLocaleString('en-US')} bytes, {listing.opcodes.toLocaleString('en-US')} opcodes</dd></div>
        <div><dt>Compiler</dt><dd className="cxc-mono">silverc {String(compiler || SILVERC_PIN).slice(0, 8)}</dd></div>
        {hash ? <div><dt>{hashLabel}</dt><dd className={hashOneLine ? 'cxc-mono cxc-hash-one' : 'cxc-mono cxc-break'}>{hashOneLine ? <ChainId value={hash} kind="script" label={hashLabel} /> : hash}</dd></div> : null}
      </dl>
      {note ? <p className="cxc-note">{note}</p> : null}
      <div className="cxc-acts">
        <button type="button" className="cxc-btn" onClick={() => save(`${file}.hex`, `${h}\n`)}>Download hex</button>
        <button type="button" className="cxc-btn" onClick={() => save(`${file}.opcodes.txt`, `${listingText(listing)}\n`)}>Download listing</button>
      </div>
      <details className="cxc-hex">
        <summary>Script hex</summary>
        <pre className="cxc-pre">{h}</pre>
      </details>
      <OpcodeListing hex={h} entryNames={entryNames} defaultOpen={!collapsed} />
    </div>
  );
}
