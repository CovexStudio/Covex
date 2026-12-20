import { useDialog } from '../lib/useDialog.js';
// LeaveSheet.jsx (runtime stream, gap audit 2026-12-10 G3). An event site cannot open windows or
// move the page (its frame has no popups and no top navigation). A link out goes through here:
// the Covex page shows the full address, and only the visitor's own tap on "Open link" opens it,
// in a new tab with noopener and noreferrer, so the new page gets no handle on Covex.
import { outsideUrl } from '../lib/platform/bridge.js';
import SheetClose from './SheetClose.jsx';
import './projectSite.css';

/** Opens an address in a new tab with no opener and no referrer. Returns true when the browser opened it. */
export function openOutside(url, win = typeof window !== 'undefined' ? window : null) {
  const href = outsideUrl(url);
  if (!href || !win) return false;
  const w = win.open(href, '_blank', 'noopener,noreferrer');
  if (w) { try { w.opener = null; } catch { /* already none */ } }
  return true;
}

export default function LeaveSheet({ ask, onAnswer }) {
  const dialog = useDialog({ open: true, onClose: () => onAnswer(false) });
  let host = '';
  let mail = false;
  try { const u = new URL(ask.url); mail = u.protocol === 'mailto:'; host = mail ? '' : u.host; } catch { host = ''; }
  return (
    <div ref={dialog} className="ps-sheet-back" role="dialog" aria-modal="true" aria-labelledby="ps-leave-title">
      <div className="ps-sheet">
        <SheetClose onClose={() => onAnswer(false)} />
        <h2 id="ps-leave-title" className="ps-sheet-title">Open a page outside Covex</h2>
        {mail
          ? <p className="ps-fine">{ask.project} wants to start an email in your mail app to the address below. It cannot see your wallet.</p>
          : <p className="ps-fine">{ask.project} links to {host || 'another web page'}. It opens in a new tab. Covex does not check that page, and it cannot see your wallet.</p>}
        <p className="ps-fine ps-leave-url">{ask.url}</p>
        <div className="ps-sheet-actions">
          <button type="button" className="cs-btn cs-btn-ghost" onClick={() => onAnswer(false)}>Stay here</button>
          <button type="button" className="cs-btn" onClick={() => onAnswer(true)}>Open link</button>
        </div>
      </div>
    </div>
  );
}

/** A dialog a site asks for (Covex.ui.confirm and Covex.ui.alert), drawn by the Covex page. */
export function AskSheet({ ask, onAnswer }) {
  const dialog = useDialog({ open: true, onClose: () => onAnswer(false) });
  return (
    <div ref={dialog} className="ps-sheet-back" role="dialog" aria-modal="true" aria-labelledby="ps-ask-title">
      <div className="ps-sheet">
        <SheetClose onClose={() => onAnswer(false)} />
        <p className="ps-context">Message from <bdi>{ask.project}</bdi></p>
        <h2 id="ps-ask-title" className="ps-sheet-title">{ask.title || ask.project}</h2>
        <p className="ps-fine ps-leave-url" style={{ fontFamily: 'inherit' }}>{ask.text}</p>
        <div className="ps-sheet-actions">
          {ask.cancel ? <button type="button" className="cs-btn cs-btn-ghost" onClick={() => onAnswer(false)}>{ask.cancel}</button> : null}
          <button type="button" className="cs-btn" onClick={() => onAnswer(true)}>{ask.ok || 'OK'}</button>
        </div>
      </div>
    </div>
  );
}
