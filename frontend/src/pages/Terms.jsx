import './docsReading.css';
import { Link } from 'react-router-dom';

/* Terms, v1.8, effective 2026-12-10.
   Plain and accurate. Cross-links to /privacy, /risk, /pricing and /readme. */

const EMAIL = 'covexstudio@gmail.com';

const Mail = () => (
  <a href={`mailto:${EMAIL}`} className="inline-flex min-h-11 items-center text-kaspa-green light:text-teal-600 hover:underline">
    {EMAIL}
  </a>
);

const Issue = () => (
  <a href="https://github.com/CovexStudio/Covex/issues/new" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-kaspa-green light:text-teal-600 hover:underline">
    open an issue on GitHub
  </a>
);

function H2({ children }) {
  return <h2 className="pt-4 text-[18px] font-semibold text-white light:text-slate-900">{children}</h2>;
}

export default function Terms() {
  return (
    <div data-covex-document="terms" className="relative pb-24">
      <div className="mx-auto w-full max-w-5xl px-5 sm:px-8">
        <header className="max-w-3xl pt-10 sm:pt-14">
          <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green light:text-teal-700">Terms</p>
          <h1 className="h-display text-white light:text-slate-900">Terms and <span className="text-kaspa-green light:text-teal-700">Conditions</span></h1>
          <p className="doc-version mt-4 font-mono text-[12px] uppercase tracking-[0.08em] text-[#adb8c6] light:text-slate-500">
            Version 1.8. Effective 2026-12-10.
          </p>
        </header>

        <div className="cx-surface cx-prose mt-8 max-w-3xl space-y-5 text-[16px] leading-[1.7] text-[#e6e8ed] light:text-slate-700">
          <p>
            Covex is non-custodial software for Kaspa covenants. With it you can write a covenant, build
            an event interface for it, publish both, and use events other people have published. Covex is not
            a bank, broker, exchange or custodian. It never holds your keys or your funds.
          </p>

          <H2>Your wallet, your signature</H2>
          <p>
            Every covenant action is signed by you in Covex Wallet, which shows what the spend does, where
            the KAS goes and the network fee before you sign. A tier payment can come from any Kaspa
            wallet. Covex cannot sign for you, move your coins or undo what you sign.
          </p>

          <H2>Events are run by their covenants</H2>
          <p>
            Each event is a covenant written by its creator. The covenant holds the KAS and decides, by its
            own code, who can spend it and when. Covex does not run, judge or settle any event, and Covex
            never broadcasts a settlement on its own. A settlement happens only when someone sends a spend
            that the covenant accepts.
          </p>
          <p>
            When an event depends on a result from outside the chain, its creator names the signers whose
            signatures the covenant accepts. Those signers only sign. The covenant checks their signatures
            on chain. Covex is not one of those signers and cannot change what they sign.
          </p>

          <H2>Creators</H2>
          <p>
            If you publish an event, you are responsible for its code, its interface, its description and any
            fee it takes. Publish only what you have the right to publish, and describe your event
            honestly. Every event gets a Details panel that Covex writes from the covenant code, so
            visitors can check what the code really does.
          </p>
          <p>
            Events reach Covex only through the Studio publish, signed in Covex Wallet. Covex assigns each
            event its address and its place on Explore by tier and locked KAS. A covenant that no longer
            holds KAS no longer appears, and a covenant that did not come through the Studio publish is
            not listed. Either way its coins stay on Kaspa and its own rules still apply.
          </p>

          <H2>Placement payments</H2>
          <p>
            A paid tier is one payment for a fixed placement period, stated on{' '}
            <Link to="/pricing" className="inline-flex min-h-11 items-center text-kaspa-green light:text-teal-600 hover:underline">Pricing</Link>. Nothing renews or charges on its own.
            Confirmed payments are final.
          </p>

          <H2>No warranty</H2>
          <p>
            Transactions confirmed on Kaspa are final. No one, including Covex, can reverse them. The
            service is provided as is, without warranty. Covenants, interfaces and signers can fail, and you can
            lose funds. You are responsible for what you sign.
          </p>
          <p>
            See also the{' '}
            <Link to="/risk" className="inline-flex min-h-11 items-center text-kaspa-green light:text-teal-600 hover:underline">Risk Disclosure</Link>, the{' '}
            <Link to="/privacy" className="inline-flex min-h-11 items-center text-kaspa-green light:text-teal-600 hover:underline">Privacy Policy</Link> and{' '}
            <Link to="/readme" className="inline-flex min-h-11 items-center text-kaspa-green light:text-teal-600 hover:underline">How Covex works</Link>.
            {' '}Questions:{' '}
            <Mail />
            {' '}or{' '}
            <Issue />.
          </p>
        </div>
      </div>
    </div>
  );
}
