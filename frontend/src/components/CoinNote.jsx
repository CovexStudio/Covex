// CoinNote (owner t273u): an honest plain English note on the page of a coin that is not a Studio
// publish and still holds KAS. The text comes from the server (GET /api/explore/removed-pages).
import { noteFor, useRemovedPages } from '../lib/removedPages.js';

export default function CoinNote({ ids, className = '' }) {
  const state = useRemovedPages();
  const note = noteFor(state, ids);
  if (!note) return null;
  return (
    <p className={`covex-coin-note ${className}`.trim()} role="note" data-coin-note="1" style={{ margin: '16px auto', maxWidth: '48rem', padding: '12px 16px', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.14)', background: '#0c0e14', color: '#f7f8fa', fontSize: '15px', lineHeight: 1.55 }}>
      {note}
    </p>
  );
}
