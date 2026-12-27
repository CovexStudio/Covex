import './docsReading.css';
import { Link } from 'react-router-dom';

/* Privacy Policy, v1.8, effective 2026-12-10. Same facts as v1.7, plus what the new Studio
   tools keep (drafts, chat, co-signing, live data). Front-of-site network named only as a CDN
   . */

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

export default function Privacy() {
  return (
    <div data-covex-document="privacy" className="relative pb-24">
      <div className="mx-auto w-full max-w-5xl px-5 sm:px-8">
        <header className="max-w-3xl pt-10 sm:pt-14">
          <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green light:text-teal-700">Privacy</p>
          <h1 className="h-display text-white light:text-slate-900"><span className="text-kaspa-green light:text-teal-700">Privacy</span> Policy</h1>
          <p className="doc-version mt-4 font-mono text-[12px] uppercase tracking-[0.08em] text-[#adb8c6] light:text-slate-500">
            Version 1.8. Effective 2026-12-10.
          </p>
        </header>

        <div className="cx-surface cx-prose mt-8 max-w-3xl space-y-5 text-[16px] leading-[1.7] text-[#e6e8ed] light:text-slate-700">
          <p>
            Covex has no accounts and no sign-up. We do not run advertising or third-party analytics,
            and covex.studio sets no cookies of its own.
          </p>
          <p>
            The web server logs the IP address, URL, browser, and time of each request, and keeps
            those logs for about two weeks. A CDN sits in front of covex.studio and also sees that
            request data. A short-lived limit in server memory uses your IP address to slow abusive
            traffic.
          </p>
          <p>
            Wallet addresses are public on Kaspa. If you use a feature tied to an address, such as
            publishing a page or looking up a paid feature, that address is sent to the Covex API and
            can appear in the logs. If you set a display name or publish an event, we store what you
            published, and it is public. Your keys stay in your wallet.
          </p>
          <p>
            Some things stay only in your browser: Covex Wallet's encrypted vault, Studio drafts, move
            keys and secrets an event interface keeps for you, values an event stores, and your chat keys.
            Clearing your browser data removes them, so keep your recovery words safe.
          </p>
          <p>
            Some things are public by design. Chat messages between players are sent on Kaspa, sealed so
            only the people in the chat can read them, but the fact that a message was sent, and when,
            is public. A spend that several people sign is passed around as a partly signed
            transaction, as a link, a file or a Covex pending-spend slot. A slot holds only the unsigned
            transaction and signatures that verify against it, never a key, and it expires after 72 hours unless a longer time up to 7 days is set.
            When an
            event interface shows live data, the Covex server fetches it from the public source, so that source
            never sees your IP address.
          </p>
          <p>
            See also the{' '}
            <Link to="/terms" className="inline-flex min-h-11 items-center text-kaspa-green light:text-teal-600 hover:underline">Terms and Conditions</Link>
            {' '}and the{' '}
            <Link to="/risk" className="inline-flex min-h-11 items-center text-kaspa-green light:text-teal-600 hover:underline">Risk Disclosure</Link>.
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
