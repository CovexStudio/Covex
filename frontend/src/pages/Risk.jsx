import './docsReading.css';
import { Link } from 'react-router-dom';

/* Risk Disclosure, v1.8, effective 2026-12-10.
   The one place on Covex that lists the risks. Cross-links to /terms and /privacy. */

function H2({ children }) {
  return <h2 className="pt-4 text-[18px] font-semibold text-white light:text-slate-900">{children}</h2>;
}

export default function Risk() {
  return (
    <div data-covex-document="risk" className="relative pb-24">
      <div className="mx-auto w-full max-w-5xl px-5 sm:px-8">
        <header className="max-w-3xl pt-10 sm:pt-14">
          <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green light:text-teal-700">Risk</p>
          <h1 className="h-display text-white light:text-slate-900"><span className="text-kaspa-green light:text-teal-700">Risk</span> Disclosure</h1>
          <p className="doc-version mt-4 font-mono text-[12px] uppercase tracking-[0.08em] text-[#adb8c6] light:text-slate-500">
            Version 1.8. Effective 2026-12-10.
          </p>
        </header>

        <div className="cx-surface cx-prose mt-8 max-w-3xl space-y-5 text-[16px] leading-[1.7] text-[#e6e8ed] light:text-slate-700">
          <p>
            This page is part of the{' '}
            <Link to="/terms" className="inline-flex min-h-11 items-center text-kaspa-green light:text-teal-600 hover:underline">Terms and Conditions</Link>.
            Read it before you put KAS into any event.
          </p>

          <H2>You can lose everything you put in</H2>
          <p>
            Every event on Covex is a covenant that holds real KAS. A bug in its code, a wrong starting
            value or a rule that does not do what its creator meant can lock funds forever or pay the
            wrong person. Covex does not audit events. The Details panel explains what the code does,
            entry by entry, and says when it cannot follow a line, but it is not a guarantee. Read it
            before you join, and do not put in money you cannot afford to lose.
          </p>

          <H2>Signers can fail or lie</H2>
          <p>
            Some events settle on a result signed by people or services the creator named. A signer can
            sign late, never sign, lose its key or sign a wrong result, and the covenant accepts any
            result that carries enough valid signatures. Several signers, a challenge window, backup
            signers and a refund deadline reduce that risk when the creator turns them on. They do not
            remove it. Check who the signers are and what happens if they stay silent.
          </p>

          <H2>Creators and participants</H2>
          <p>
            Covex does not check who a creator is or whether an event description is honest. Only the
            covenant code counts. In shared spends and games, the other people involved may never sign,
            may stop playing or may act against you within the rules.
          </p>

          <H2>Event interfaces and shown data</H2>
          <p>
            Event interfaces are written by creators. They run sealed off from your wallet and keys, but they
            can still show wrong or misleading text. Prices and other live figures on an interface come from
            outside sources, can be wrong or late, and never decide an outcome. What your wallet shows
            before you sign is what counts.
          </p>

          <H2>Keys and finality</H2>
          <p>
            Confirmed transactions are final. Covex cannot reverse them, recover lost keys or recovery
            words, or get funds back for you. Anyone with your recovery words controls your wallet.
          </p>

          <H2>The network and the software</H2>
          <p>
            Kaspa is a public network. Congestion, fee spikes, reorganizations and protocol changes can
            delay or affect transactions. Covenants on Kaspa are new. The compiler, the wallet and Covex
            itself are experimental and provided as is, without warranty. Laws on digital assets and
            games decided by chance vary by country. You are responsible for following the rules where you take part.
          </p>
          <p>
            See also the{' '}
            <Link to="/privacy" className="inline-flex min-h-11 items-center text-kaspa-green light:text-teal-600 hover:underline">Privacy Policy</Link>.
          </p>
        </div>
      </div>
    </div>
  );
}
