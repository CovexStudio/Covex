// IdeNotice.jsx (design stream). Studio covers the whole window, so the site's header, footer and
// terms notice are hidden while it is open (they sat under it and were unreachable). The same terms
// sentence shows here instead, in the workspace's own top rows, until it is dismissed or accepted.
import { useEffect, useState } from 'react';
import { WELCOME_DOCUMENTS, readWelcomeAcceptance, welcomeNoticeDismissed, dismissWelcomeNotice } from '../../lib/welcomeConsent.js';

/** Marks the page while Studio is open so the site shell under it is hidden and out of tab order. */
export function useIdeOpen() {
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('covex-ide-open');
    return () => root.classList.remove('covex-ide-open');
  }, []);
}

export default function IdeNotice() {
  const [open, setOpen] = useState(() => { try { return !readWelcomeAcceptance() && !welcomeNoticeDismissed(); } catch { return false; } });
  if (!open) return null;
  return (
    <div className="ide-notice" role="region" aria-label="Terms notice" data-testid="ide-notice">
      <p className="ide-notice-text">
        Spending rules locked on Kaspa. Connecting a wallet, signing, or deploying means you accept the{' '}
        <a href={WELCOME_DOCUMENTS.terms.href}>Terms</a>{' '}and{' '}<a href={WELCOME_DOCUMENTS.risk.href}>Risk Disclosure</a>.
      </p>
      <button type="button" className="ide-icon-btn ide-notice-x" aria-label="Dismiss" title="Dismiss" onClick={() => { try { dismissWelcomeNotice(); } catch { /* storage off */ } setOpen(false); }}>
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
      </button>
    </div>
  );
}
