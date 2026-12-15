import { useState } from 'react';
import { architectureById } from '../lib/covenantCatalog.js';

// Programs this page can load. Fan-out and merge are the same lineage source,
// so they are one card. Sequencing and the hash step load on the Kaspa script
// lane. The note under the cards keeps the funding and KIP-22 limits.
const CHOICES = [
  {
    id: 'plain',
    title: 'One signature',
    blurb: 'One key signs, and the coin opens. The script does not carry a counter or a covenant id into the next output.',
  },
  {
    id: 'continue',
    title: 'Continue this lock',
    blurb: 'The next output must pay the locking script you name, minus a fee of 1000 sompi. Pass this contract’s own lock to continue it.',
  },
  {
    id: 'route',
    title: 'A second lock',
    blurb: 'Input 0 spends this contract. Input 1 and output 1 must carry the other locking script you name.',
  },
  {
    id: 'allowance',
    title: 'A fixed pledge',
    blurb: 'Each spend pays a set amount to one public key. Anything left stays on this lock. The funder key can take the coin back.',
  },
  {
    id: 'lineage',
    title: 'Amount state',
    blurb: 'The next output carries an amount this contract checks. One entry. Covex does not lock KAS to this template, and this page does not build that transaction.',
  },
  {
    id: 'groth16',
    title: 'Groth16 check',
    blurb: 'The verifying key is fixed when this covenant is compiled. The creator connects the circuit that matches that key. This page does not build that proof. A compile is not a checked proof.',
  },
  {
    id: 'winner-payout',
    title: 'Winner payout',
    blurb: 'The constructor holds the blake2b of the verifying key. The winner pushes that key, the proof, and the statement. The funder can take the coin back after the timeout. This page does not build the proof and does not lock KAS.',
  },
  {
    id: 'risc0',
    title: 'RISC Zero check',
    blurb: 'The image id is fixed when this covenant is compiled and the spend brings a RISC Zero Groth16 receipt for it. The creator connects that circuit. RISC Zero Succinct receipts are closed after a security advisory. This page does not build that proof. A compile is not a checked proof.',
  },
  {
    id: 'sequencing',
    title: 'Sequencing commitment',
    blurb: 'The compiler emits OpChainblockSeqCommit for one 32-byte block id. This page does not fund the address.',
  },
  {
    id: 'merkle',
    title: 'Merkle-root lock',
    lane: 'script',
    blurb: 'The satisfier pushes two values. The redeem joins them, hashes them, and checks a 32-byte root. This is one hash step, not a hidden script tree.',
  },
];

export default function CovenantArchitecture({ onSelect }) {
  const [id, setId] = useState('');
  const sequencing = architectureById('sequencing');
  const merkle = architectureById('merkle');

  return (
    <>
    <section
      id="build-programs"
      className="mt-4 rounded-2xl border border-white/15 bg-[#10141c] p-4 sm:p-5"
      data-testid="covenant-architecture"
    >
      <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8]">Programs</p>
      <h2 className="mt-2 text-[1.35rem] font-semibold tracking-tight text-[#f7f8fa]">Load a program</h2>
      <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-[#c8c8cc]">
        Choose a program. It replaces the editor. Compile it, and this page shows what that redeem can do.
      </p>
      <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-label="Programs">
        {CHOICES.map((choice) => {
          const row = architectureById(choice.id);
          const on = id === choice.id;
          return (
            <button
              key={choice.id}
              type="button"
              data-architecture={choice.id}
              aria-pressed={on}
              onClick={() => {
                setId(choice.id);
                if (row?.source) onSelect(row.source, choice.lane === 'script' ? { lane: 'script' } : undefined);
              }}
              className={`flex h-full min-h-11 flex-col items-start rounded-2xl border px-4 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-white/50 ${
                on
                  ? 'border-white/80 bg-white/[0.06]'
                  : 'border-white/15 bg-black/20'
              }`}
            >
              <span className="text-[15px] font-semibold text-[#f7f8fa]">{choice.title}</span>
              <span className="mt-1 text-[13px] leading-5 text-[#c8c8cc]">{choice.blurb}</span>
            </button>
          );
        })}
      </div>
    </section>
    <div className="mt-5 space-y-3" data-testid="covenant-architecture-note">
      <p className="text-[13px] leading-relaxed text-[#c8c8cc]">The opcode editor accepts opcode names and a redeem you already have.</p>
      <p className="text-[13px] leading-relaxed text-[#9aa3ad]">
        <span className="font-semibold text-[#f7f8fa]">{sequencing.title}.</span> {sequencing.sentence}
      </p>
      <p className="text-[13px] leading-relaxed text-[#9aa3ad]">
        <span className="font-semibold text-[#f7f8fa]">{merkle.title}.</span> {merkle.sentence}
      </p>
    </div>
    </>
  );
}
