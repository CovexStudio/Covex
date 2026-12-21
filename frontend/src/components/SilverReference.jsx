import { useEffect, useRef, useState } from 'react';
import { BookOpen, Copy, Check, ChevronDown, ChevronRight } from '../lib/routeIcons.js';
import { highlightSegments } from '../lib/silverContract.js';
import { copyToClipboard, COPY_DWELL_MS } from '../lib/copy';

import './silverReference.css';

// Keep each copy-only lesson a complete program for the same compiler route
// as Build. Timelocks use the installed silverc spellings.
const SNIPPETS = [
  {
    title: 'The shape of a covenant',
    note: 'This entry requires exactly one output. Anyone can choose the recipient.',
    code: `pragma silverscript ^0.1.0;

contract Vault() {
    entry release() {
        require(tx.outputs.length == 1);
    }
}`,
  },
  {
    title: 'Two ways to spend',
    note: 'The fast entry takes a positive number. The slow entry takes a negative number. Neither entry accepts zero.',
    code: `contract TwoWays() {
    entry fast(int n) {
        require(n > 0);
    }

    entry slow(int n) {
        require(n < 0);
    }
}`,
  },
  {
    title: 'Branch on an argument',
    note: 'A choice of 1 requires one output. Every other value requires two.',
    code: `contract Branch() {
    entry spend(int choice) {
        if (choice == 1) {
            require(tx.outputs.length == 1);
        } else {
            require(tx.outputs.length == 2);
        }
    }
}`,
  },
  {
    title: 'Read the spending transaction',
    note: 'The first two outputs must add up to the value of this input. The script leaves the recipients unrestricted.',
    code: `contract Split() {
    entry payout() {
        require(
            tx.outputs[0].value + tx.outputs[1].value
            == tx.inputs[this.activeInputIndex].value
        );
    }
}`,
  },
  {
    title: 'A named constant',
    note: 'The compiler sets LIMIT to 1,000. The check applies to the amount argument only. It does not cap a transaction output.',
    code: `contract Const() {
    int constant LIMIT = 1000;

    entry spend(int amount) {
        require(amount <= LIMIT);
    }
}`,
  },
  {
    title: 'Wait before spending',
    note: 'This input needs a relative delay of at least 2,592,000 DAA score units. The elapsed time can vary.',
    code: `contract Vesting() {
    entry withdraw() {
        require(this.ageDaa >= 2592000);
    }
}`,
  },
  {
    title: 'Not before a date',
    note: 'The transaction needs a DAA lock time of at least 487,234,567. Use the DAA converter to estimate a score for a date. Replace the sample score before use.',
    code: `contract Deadline() {
    entry withdraw() {
        require(tx.daa >= 487234567);
    }
}`,
  },
];

const TYPES = [
  ['int', 'whole number'],
  ['bool', 'true or false'],
  ['string', 'text'],
  ['byte', 'one byte'],
  ['byte[N]', 'exactly N bytes'],
  ['pubkey', 'a public key, 32 bytes'],
  ['sig', 'a signature, 65 bytes'],
];

const INTROSPECTION = [
  ['this.activeInputIndex', 'which input is being spent'],
  ['tx.inputs', 'the spending transaction inputs'],
  ['tx.inputs.length', 'number of inputs'],
  ['tx.outputs', 'the spending transaction outputs'],
  ['tx.outputs.length', 'number of outputs'],
  ['tx.version', 'the transaction version'],
];

/** A snippet with its own copy button. It never writes to the editor. */
function Snippet({ item }) {
  const [status, setStatus] = useState('');
  const pending = useRef(false);
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(''), COPY_DWELL_MS.inline);
    return () => clearTimeout(timer);
  }, [status]);
  const copy = async () => {
    if (pending.current) return;
    pending.current = true;
    setStatus('');
    const ok = await copyToClipboard(item.code);
    pending.current = false;
    setStatus(ok ? 'Copied' : 'Copy failed. Select and copy the code below.');
  };
  return (
    <section className="sil-example">
      <div className="sil-title">
        <h3>{item.title}</h3>
        <button type="button" className="sil-copy" onClick={copy}
          aria-label={`Copy: ${item.title}`} title="Copy source">
          {status === 'Copied' ? <Check size={17} aria-hidden="true"/> : <Copy size={17} aria-hidden="true"/>}
        </button>
      </div>
      <span role="status" className={status === 'Copied' ? 'sr-only' : undefined}>{status}</span>
      <p>{item.note}</p>
      <pre className="silver-code" tabIndex={0} aria-label={`Source for ${item.title}`}>
        {highlightSegments(item.code).map((s, i) => <span key={i} className={s.cls}>{s.text}</span>)}
      </pre>
    </section>
  );
}

function Glossary({ title, rows }) {
  return (
    <section className="sil-glossary">
      <h3>{title}</h3>
      <dl>
        {rows.map(([name, what]) => (
          <div key={name}>
            <dt><code>{name}</code></dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export default function SilverReference() {
  const [open, setOpen] = useState(false);

  return (
    <section className="sil-reference">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center gap-2 px-4 py-3 text-left hover:bg-white/[0.03] light:hover:bg-slate-50 transition-colors"
      >
        <BookOpen size={15} className="text-kaspa-green light:text-teal-700 shrink-0" aria-hidden="true" />
        <span className="text-sm font-bold text-white light:text-slate-900">Language reference</span>
        <span className="ml-auto text-[#f7f8fa] light:text-slate-600" aria-hidden="true">
          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </span>
      </button>

      {open && (
        <div className="sil-content">
          <p>Copy an example and paste it into SilverScript to try it. Opening this reference is safe because nothing on this panel writes to your source.</p>
          {SNIPPETS.map((item) => <Snippet key={item.title} item={item} />)}
          <Glossary title="Types" rows={TYPES} />
          <Glossary title="Introspection" rows={INTROSPECTION} />
        </div>
      )}
    </section>
  );
}
