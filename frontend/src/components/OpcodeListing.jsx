// Build's opcode view: a monospace listing of the compiled redeem with offsets,
// opcodes and pushes in different colors, long data shortened in the middle
// (tap to expand), entry branches labelled when the ABI gives entry names, a
// byte and opcode count, and Copy. Display only: it does not sign or send KAS.
import { useMemo, useState } from 'react';
import { copyToClipboard } from '../lib/copy';
import { entryBranchLabels, listOpcodes, listingText, middleTruncate } from '../lib/opcodeListing.js';

function DataCell({ hex }) {
  const [open, setOpen] = useState(false);
  const short = middleTruncate(hex);
  if (short === hex) return <span className="opl-data">{hex}</span>;
  return (
    <button type="button" className="opl-data opl-data-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)} title={open ? 'Shorten' : 'Show all bytes'}>
      {open ? hex : short}
    </button>
  );
}

function CopyButton({ label, value }) {
  const [state, setState] = useState('');
  return (
    <button
      type="button"
      className="opl-copy"
      onClick={async (event) => {
        event.preventDefault();
        const ok = await copyToClipboard(value);
        setState(ok ? 'Copied' : 'Copy failed');
        setTimeout(() => setState(''), 1600);
      }}
    >
      {state || label}
    </button>
  );
}

export default function OpcodeListing({ hex, entryNames = [], defaultOpen = true }) {
  const listing = useMemo(() => listOpcodes(hex), [hex]);
  const labels = useMemo(() => (listing ? entryBranchLabels(listing.rows, entryNames) : new Map()), [listing, entryNames]);
  if (!listing || !listing.rows.length) return null;
  const width = Math.max(4, listing.bytes.toString(16).length);
  return (
    <details className="opl" open={defaultOpen ? true : undefined} data-opcode-listing>
      <summary className="opl-summary">
        <span className="opl-title">Opcodes</span>
        <span className="opl-count" data-opcode-count-header>{listing.bytes} {listing.bytes === 1 ? 'byte' : 'bytes'}, {listing.opcodes} {listing.opcodes === 1 ? 'opcode' : 'opcodes'}, {listing.pushes} {listing.pushes === 1 ? 'push' : 'pushes'}</span>
      </summary>
      <div className="opl-tools">
        <CopyButton label="Copy hex" value={String(hex || '').toLowerCase()} />
        <CopyButton label="Copy listing" value={listingText(listing)} />
        <span className="opl-legend" aria-hidden="true"><i className="opl-k-op">opcode</i> <i className="opl-k-push">push</i> <i className="opl-k-flow">branch</i></span>
      </div>
      <div className="opl-scroll" tabIndex={0} aria-label="Opcode listing">
        <ol className="opl-rows">
          {listing.rows.map((row, index) => (
            <li key={row.offset} className={`opl-row opl-${row.kind}`} style={{ '--opl-depth': row.depth }}>
              {labels.has(index) ? <span className="opl-branch" data-opcode-branch>{labels.get(index)}</span> : null}
              <span className="opl-off">{row.offset.toString(16).padStart(width, '0')}</span>
              <span className="opl-name">{row.name}</span>
              {row.kind === 'push' ? <DataCell hex={row.data} /> : null}
            </li>
          ))}
        </ol>
        {listing.cut ? <p className="opl-note">The script ends inside a push. The rows stop there.</p> : null}
      </div>
    </details>
  );
}
