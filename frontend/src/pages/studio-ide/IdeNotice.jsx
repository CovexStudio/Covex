// Use the in-workspace terms notice so it remains reachable above the editor.
import { useLayoutEffect, useState } from 'react';
import { WELCOME_DOCUMENTS, readWelcomeAcceptance, welcomeNoticeDismissed, dismissWelcomeNotice } from '../../lib/welcomeConsent.js';

/** Reserve the navigation height and hide the footer before the first editor paint. */
export function useIdeOpen() {
  useLayoutEffect(() => {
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
        Connecting, signing or deploying means you accept the{' '}
        <span className="ide-notice-links"><a href={WELCOME_DOCUMENTS.terms.href}>Terms</a>{' '}and{' '}<a href={WELCOME_DOCUMENTS.risk.href}>Risk Disclosure</a>.</span>
      </p>
      <button type="button" className="ide-icon-btn ide-notice-x" aria-label="Dismiss" title="Dismiss" onClick={() => { try { dismissWelcomeNotice(); } catch { /* storage off */ } setOpen(false); }}>
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
      </button>
    </div>
  );
}
