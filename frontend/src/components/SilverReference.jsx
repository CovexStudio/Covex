import { useState } from 'react';
import { BookOpen, Copy, Check, ChevronDown, ChevronRight } from '../lib/routeIcons.js';
import { highlightSegments } from '../lib/silverContract.js';
import { copyToClipboard, COPY_DWELL_MS } from '../lib/copy';

/**
 * SilverReference - a closed-by-default language reference beside the editor.
 *
 * WHY THIS IS NOT THE EXAMPLES MENU THAT WAS REMOVED. The owner directive of
 * 2026-08-13 removed the template catalog, the assistant and the pre-filled
 * starter buffer, and said examples return "one by one, as reference material,
 * never as pre-filled buffers". This is reference material and nothing else:
 *
 *   - it never writes to the editor. Every snippet is COPY only, so the buffer
 *     changes because a person pasted, not because a panel decided;
 *   - it holds language constructs, not covenant templates. There is no vault,
 *     no escrow, no catalog of things to deploy. It answers "how do I write a
 *     branch" and stops there;
 *   - it starts closed, so the page a visitor lands on is still one empty
 *     editor.
 *
 * EVERY SNIPPET COMPILES THROUGH THE ROUTE THIS PANEL INSTRUCTS, which is a
 * stronger claim than "silverc accepts it" and is the one that matters, because
 * the instruction here is "copy this and paste it into the editor".
 *
 * compiler.rs is_silverscript_source routes a source to silverc only if it carries
 * `pragma silverscript`, or BOTH a `contract <Name>(` line and an `entry`/`function`
 * line. Anything else goes to parse_dsl instead, which fails it with "No outcome
 * branches found" and NO compiler_message, so the editor shows no diagnostic and no
 * Go to line either: a dead end that reads as the reader's own fault.
 *
 * Two snippets here were bare `entry` fragments and dead-ended on exactly that. They
 * were verified as whole contract FILES and then shipped as fragments, so the check
 * and the shipped text were not the same thing. Each snippet is now a whole contract,
 * and the re-verification below extracted the literal shipped strings rather than
 * retyping them. On 2026-09-11, POST /api/compile answered for all five:
 *
 *   1 pragma silverscript ^0.1.0;   OK  language=silverscript  17 bytes
 *   2 contract TwoWays()            OK  language=silverscript  47 bytes
 *   3 contract Branch()             OK  language=silverscript  34 bytes
 *   4 contract Split()              OK  language=silverscript  22 bytes
 *   5 contract Const()              OK  language=silverscript  26 bytes
 *   6 contract Vesting()            OK  language=silverscript  28 bytes
 *   7 contract Deadline()           OK  language=silverscript  29 bytes
 *
 * THE TWO TIMELOCKS WERE ABSENT UNTIL THE COMPILER MOVED. The box ran a silverc
 * predating v1-rc1 until 2026-09-11, and the two spellings disagreed across that
 * boundary: the relative age check was `this.age` before and is `this.ageDaa`
 * now, and an absolute deadline was `tx.locktime` before and is `tx.daa` now.
 * No spelling satisfied both, so neither construct was shown rather than show one
 * that breaks under the reader's compiler.
 *
 * The box now runs v1.0.0, so the v1 spellings are simply correct and both are
 * here. They are also the reason this panel is COUPLED to the installed binary:
 * roll silverc back and snippets 6 and 7 stop compiling, exactly as 3 and 4 once
 * did. The same coupling is recorded on lib/daa.js, which emits the deadline line
 * for the calculator.
 */

// Verified compiling on the live compiler and on silverc v1.0.0, 2026-09-11.
const SNIPPETS = [
  {
    title: 'The shape of a covenant',
    note: 'A contract, one entry, one condition. Every covenant is this plus more conditions.',
    code: `pragma silverscript ^0.1.0;

contract Vault() {
    entry release() {
        require(tx.outputs.length == 1);
    }
}`,
  },
  {
    title: 'Two ways to spend',
    note: 'Several entries means several routes out, each with its own rule. This is how a refund path lives beside a payout path.',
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
    note: 'if / else inside an entry, so one route can still decide between outcomes.',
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
    note: 'Introspection is what makes a covenant a covenant: the script inspects the transaction trying to spend it. This one requires that two outputs together carry the whole locked value.',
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
    note: 'Fixed at compile time and baked into the script, so it cannot be argued with later.',
    code: `contract Const() {
    int constant LIMIT = 1000;

    entry spend(int amount) {
        require(amount <= LIMIT);
    }
}`,
  },
  {
    title: 'Wait before spending',
    note: 'A relative age: the covenant cannot be spent until it has been on chain this long. The unit is DAA score, not seconds.',
    code: `contract Vesting() {
    entry withdraw() {
        require(this.ageDaa >= 2592000);
    }
}`,
  },
  {
    title: 'Not before a date',
    note: 'An absolute deadline, as a DAA score. The calculator below the editor converts a moment into the number to put here.',
    code: `contract Deadline() {
    entry withdraw() {
        require(tx.daa >= 487234567);
    }
}`,
  },
];

// The types the compiler names in its own parse error, so this list cannot drift
// from the language by being copied out of a tutorial.
const TYPES = [
  ['int', 'whole number'],
  ['bool', 'true or false'],
  ['string', 'text'],
  ['byte', 'one byte'],
  ['byte[N]', 'exactly N bytes'],
  ['pubkey', 'a public key, 32 bytes'],
  ['sig', 'a signature, 65 bytes'],
];

// Read off silverc's "expected one of tokens" list from BOTH compilers, and
// filtered to the ones present in both, so nothing here stops working when the
// box's compiler moves. `this.age` / `this.ageDaa` and `tx.locktime` / `tx.daa`
// are excluded for exactly that reason: each exists on one side only.
const INTROSPECTION = [
  ['this.activeInputIndex', 'which input is being spent'],
  ['tx.inputs', 'the spending transaction inputs'],
  ['tx.inputs.length', 'how many there are'],
  ['tx.outputs', 'and its outputs'],
  ['tx.outputs.length', 'how many there are'],
  ['tx.version', 'the transaction version'],
];

/** A snippet with its own copy button. It never writes to the editor. */
function Snippet({ item }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  // Through lib/copy for the same reason OutRow is: `navigator.clipboard?.writeText(x).then()`
  // short-circuits the WHOLE chain where clipboard is undefined, so the click was a silent
  // no-op, and a rejected write had no .catch and was an unhandled rejection. Either way the
  // button looked like it had worked. copyToClipboard never throws and returns a boolean.
  const copy = async () => {
    const ok = await copyToClipboard(item.code);
    setFailed(!ok);
    if (ok) setCopied(true);
    setTimeout(() => (ok ? setCopied(false) : setFailed(false)), COPY_DWELL_MS.inline);
  };
  return (
    <div className="rounded-xl border border-white/10 light:border-slate-200 bg-black/25 light:bg-slate-50 overflow-hidden">
      <div className="flex items-start gap-2 px-2.5 py-2 border-b border-white/[0.06] light:border-slate-200">
        <div className="min-w-0 flex-1">
          <div className="text-[11.5px] font-bold text-white light:text-slate-900">{item.title}</div>
          <div className="text-[10.5px] text-[#f7f8fa] light:text-slate-600 leading-snug mt-0.5">{item.note}</div>
        </div>
        <button
          type="button"
          onClick={copy}
          aria-label={`Copy: ${item.title}`}
          className="shrink-0 inline-flex items-center gap-1 min-h-[28px] px-2 rounded-lg border border-white/10 light:border-slate-300 text-[10.5px] font-semibold text-[#f7f8fa] light:text-slate-700 hover:border-kaspa-green/40 hover:text-kaspa-green light:hover:text-teal-700 transition-colors"
        >
          {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
          {copied ? 'Copied' : failed ? 'Copy failed' : 'Copy'}
        </button>
      </div>
      <pre className="silver-code overflow-x-auto" style={{ padding: '0.625rem 0.75rem', fontSize: 11 }}>
        {highlightSegments(item.code).map((s, i) => (
          s.cls ? <span key={i} className={s.cls}>{s.text}</span> : <span key={i}>{s.text}</span>
        ))}
      </pre>
    </div>
  );
}

export default function SilverReference() {
  const [open, setOpen] = useState(false);

  return (
    <section className="rounded-2xl border border-white/[0.08] light:border-slate-200 bg-[#10131a] light:bg-white overflow-hidden">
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
        <div className="px-4 pb-4 space-y-3">
          <p className="text-[11.5px] text-[#f7f8fa] light:text-slate-600 leading-relaxed">
            Every snippet here compiles. Copy one and paste it into the editor; nothing
            on this panel writes to your source by itself.
          </p>

          <div className="space-y-2.5">
            {SNIPPETS.map((item) => <Snippet key={item.title} item={item} />)}
          </div>

          <div>
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#f7f8fa] light:text-slate-700 mb-1.5">Types</h3>
            <dl className="grid grid-cols-1 gap-y-1">
              {TYPES.map(([name, what]) => (
                <div key={name} className="flex items-baseline gap-2 min-w-0">
                  <dt className="font-mono text-[11px] text-kaspa-green/90 light:text-teal-700 shrink-0">{name}</dt>
                  <dd className="text-[10.5px] text-[#f7f8fa] light:text-slate-600 truncate">{what}</dd>
                </div>
              ))}
            </dl>
          </div>

          <div>
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#f7f8fa] light:text-slate-700 mb-1.5">Introspection</h3>
            <dl className="grid grid-cols-1 gap-y-1">
              {INTROSPECTION.map(([name, what]) => (
                <div key={name} className="flex items-baseline gap-2 min-w-0">
                  <dt className="font-mono text-[11px] text-[#E8AF34] light:text-amber-700 shrink-0">{name}</dt>
                  <dd className="text-[10.5px] text-[#f7f8fa] light:text-slate-600 truncate">{what}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      )}
    </section>
  );
}
