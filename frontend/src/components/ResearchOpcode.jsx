import { Link } from 'react-router-dom';
import { listOpcodes } from '../lib/opcodeListing.js';
import roadmap from '../lib/roadmap.json';

// The examples illustrate the offline review scenarios. Never infer a live
// network state, activation threshold or spending permission from this view.
function ActivationNotes({ op }) {
  const byte = op.byte.slice(2).toLowerCase();
  const hex = '01' + byte + byte;
  const [push, instruction] = listOpcodes(hex)?.rows ?? [];
  const matches = push?.data === byte && instruction?.offset === 2 && instruction.name === op.released;
  return (
    <details className="lx-probes mt-3">
      <summary className="focus-visible:outline-2 focus-visible:outline-offset-2">Why is this unavailable on mainnet?</summary>
      <p className="mt-2">
        The instruction appears in a research branch. The{' '}
        <a className="text-kaspa-green underline" href={roadmap.sources.parameters} rel="noreferrer">mainnet settings</a>{' '}
        reviewed on {roadmap.reviewed} give no activation date.
      </p>
      <p className="my-3">These scores are fictional. This preview never enables spending.</p>
      <dl className="lx-evidence">
        <div>
          <dt>Future activation</dt>
          <dd>Both nodes report a DAA score of 499. A release that sets the threshold at 500 would still be waiting.</dd>
        </div>
        <div>
          <dt>Stale tip</dt>
          <dd>If a node is out of sync or its reading is too old, wait for fresh readings from independent nodes.</dd>
        </div>
        <div>
          <dt>Conflicting tips</dt>
          <dd>Two synchronized nodes report 500 and 501. Check that they agree on the same chain history and score before relying on either reading.</dd>
        </div>
      </dl>
      <p className="mt-3 font-semibold">Historical decode with Rusty Kaspa {roadmap.reference}</p>
      <code>{hex}</code>
      <p className="mt-1">
        {matches
          ? <>The first byte pushes 0x{push.data} as data. The final byte is {instruction.name}. Executing it would fail.</>
          : 'The local byte table differs from this reference. Keep the original bytes and check the matching release.'}
      </p>
    </details>
  );
}

// A dated, read-only view. This component must never feed the assembler or a wallet.
export default function ResearchOpcode({ byte }) {
  const op = roadmap.opcodes.find(item => item.byte.toLowerCase() === byte?.toLowerCase());
  if (!op) return null;
  return (
    <div className="mt-5 min-w-0 text-base leading-relaxed">
      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-8" data-research-only={op.byte}>
        <div>
          <div className="text-sm text-gray-400">Rusty Kaspa {roadmap.reference}</div>
          <code className="break-all">{op.byte} {op.released}</code>
          <div className="mt-1">Invalid when executed.</div>
        </div>
        <div>
          <div className="text-sm text-gray-400">Research branch only</div>
          <code className="break-all text-kaspa-green">{op.byte} {op.name}</code>
          <div className="mt-1">{op.use}.</div>
        </div>
      </div>
      <p className="mt-4" aria-live="polite" aria-atomic="true">
        <span className="sr-only">{op.byte} is invalid in {roadmap.reference}. The proposal would {op.use.toLowerCase()}. </span>
        {op.constraint}
      </p>
      <ActivationNotes op={op} />
      <div className="mt-2 flex flex-wrap gap-x-6 text-sm">
        <a className="inline-flex min-h-11 items-center text-kaspa-green hover:underline" href={roadmap.sources.opcodes} rel="noreferrer">Proposal reviewed {roadmap.reviewed}</a>
        <Link className="inline-flex min-h-11 items-center text-kaspa-green hover:underline" to={'/roadmap?opcode=' + encodeURIComponent(op.name) + '#opcodes'}>
          Read the roadmap
        </Link>
      </div>
    </div>
  );
}
