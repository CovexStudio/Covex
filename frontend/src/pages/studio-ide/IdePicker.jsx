import { plainName } from './ideLang.js';
// IdePicker.jsx (design stream, t314u). /studio with no covenant chosen: a compact
// picker inside the workspace shell. The creator's covenants, drafts and workspaces saved on Covex,
// open by id, claim one made elsewhere, or go to Build. Picking one opens the full workspace.
import { useEffect, useMemo, useState } from 'react';
import { useWallet } from '../../components/WalletContext';
import { listProjects } from '../../lib/platform/api.js';
import { Link, useNavigate } from 'react-router-dom';
import { listMine } from '../../lib/platform/myCovenants.js';
import { listDrafts } from '../../lib/platform/studioDrafts.js';
import { buildClaimPath } from '../../lib/claim/publishHandoff.js';

const HEX64 = /[0-9a-f]{64}/;
const short = (h) => (h ? `${h.slice(0, 8)}…${h.slice(-6)}` : '');
const kas = (sompi) => { const n = Number(sompi || 0) / 1e8; return n ? `${n.toLocaleString('en-US', { maximumFractionDigits: 4 })} KAS` : ''; };
const when = (ms) => { if (!ms) return ''; try { return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return ''; } };

/** Rows for the picker, newest first. Pure, for tests. */
export function pickerRows(mine = [], drafts = [], saved = []) {
  const seen = new Set();
  const rows = [];
  for (const c of mine) {
    const id = String(c.covenant_id || c.txid || '').toLowerCase();
    if (!HEX64.test(id) || seen.has(id)) continue;
    seen.add(id);
    rows.push({ id, kind: c.claimed ? 'Claimed' : 'Funded', name: plainName(c.contract) || 'Covenant', detail: kas(c.sompi), at: c.saved_at || 0 });
  }
  for (const d of drafts) {
    const id = String(d.id || '').toLowerCase();
    if (!HEX64.test(id) || seen.has(id)) continue;
    seen.add(id);
    rows.push({ id, kind: 'Draft', name: plainName(d.contract) || 'Draft', detail: 'Not funded yet', at: d.saved_at || 0 });
  }
  for (const w of saved) {
    const id = String(w.covenant || w.cid || w.id || '').toLowerCase();
    if (!HEX64.test(id) || seen.has(id)) continue;
    seen.add(id);
    rows.push({ id, kind: 'Saved on Covex', name: w.name || plainName(w.contract) || 'Workspace', detail: w.rev ? `Revision ${w.rev}` : '', at: (w.updated || 0) * 1000 });
  }
  return rows.sort((a, b) => b.at - a.at);
}

/** Covenants published on Covex by one wallet, as picker rows. Pure, for tests. */
export function walletRows(projects = [], address = '') {
  const me = String(address || '').trim();
  if (!me) return [];
  const out = [];
  for (const p of projects) {
    if (String(p?.owner_address || '').trim() !== me) continue;
    for (const root of p?.record?.roots || []) {
      const id = String(root?.covenant_id || '').toLowerCase();
      if (!HEX64.test(id)) continue;
      out.push({ id, kind: 'On Covex', name: p?.record?.name || plainName(root?.contract) || 'Covenant', detail: '', at: (p.updated_at || p.created_at || 0) * 1000 });
    }
  }
  return out;
}

export default function IdePicker({ saved = [] }) {
  const navigate = useNavigate();
  const [raw, setRaw] = useState('');
  const [err, setErr] = useState('');
  const wallet = useWallet();
  const me = String(wallet?.address || '').trim();
  // Covenants this wallet published on Covex, so a connected wallet never reads as an empty browser.
  const [walletState, setWalletState] = useState({ me: '', status: 'idle', rows: [] });
  useEffect(() => {
    if (!me) { setWalletState({ me: '', status: 'idle', rows: [] }); return undefined; }
    let live = true;
    setWalletState({ me, status: 'loading', rows: [] });
    listProjects({ owner: me }).then((ps) => { if (live) setWalletState({ me, status: 'done', rows: walletRows(Array.isArray(ps) ? ps : [], me) }); })
      .catch(() => { if (live) setWalletState({ me, status: 'error', rows: [] }); });
    return () => { live = false; };
  }, [me]);
  const fromWallet = walletState.me === me ? walletState.rows : [];
  const walletStatus = !me ? 'none' : walletState.me === me ? walletState.status : 'loading';
  const rows = useMemo(() => pickerRows(listMine(), listDrafts(), [...saved, ...fromWallet]), [saved, fromWallet]);
  const open = (e) => {
    e.preventDefault();
    const m = String(raw).toLowerCase().replace(/^0x/, '').match(HEX64);
    if (!m) { setErr('Paste a 64 character covenant id. It is on the deploy result and on My covenants.'); return; }
    navigate(`/studio/w/${m[0]}`);
  };
  return (
    <section className="ide-picker" aria-labelledby="ide-picker-title" data-testid="ide-picker">
      <header className="ide-picker-head">
        <p className="ide-eyebrow">Studio</p>
        <h1 id="ide-picker-title" className="ide-picker-title">Choose a covenant to work on</h1>
        <p className="ide-blank-text">Studio opens for a covenant you funded in Build or claimed there. Drafts you are designing before funding are here too.</p>
      </header>
      {rows.length ? (
        <ul className="ide-picker-list" aria-label="Your covenants and drafts">
          {rows.map((r) => (
            <li key={r.id}>
              <Link className="ide-picker-row" to={`/studio/w/${r.id}`}>
                <span className="ide-picker-name">{r.name}</span>
                <span className={`ide-picker-kind is-${r.kind === 'Draft' ? 'draft' : 'live'}`}>{r.kind}</span>
                <span className="ide-picker-id">{short(r.id)}</span>
                <span className="ide-picker-detail">{[r.detail, when(r.at)].filter(Boolean).join(', ')}</span>
                <span className="ide-picker-go">Open</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="ide-picker-none">
          {walletStatus === 'loading' ? (
            <>
              <p className="ide-blank-title">Looking up your wallet's covenants</p>
              <p className="ide-blank-text">Checking what this wallet published on Covex. Drafts and covenants saved in this browser show here too.</p>
            </>
          ) : walletStatus === 'done' ? (
            <>
              <p className="ide-blank-title">No covenants for this wallet yet</p>
              <p className="ide-blank-text">This wallet has not published a covenant on Covex, and this browser holds no drafts. Write and fund one in Build, or claim one you made elsewhere. Then it opens here with every tool.</p>
            </>
          ) : walletStatus === 'error' ? (
            <>
              <p className="ide-blank-title">Could not check this wallet's covenants</p>
              <p className="ide-blank-text">Covex did not answer just now, and this browser holds no drafts. Try again in a moment, or open a covenant by its id below.</p>
            </>
          ) : (
            <>
              <p className="ide-blank-title">No covenants in this browser yet</p>
              <p className="ide-blank-text">Write and fund one in Build, or claim one you made elsewhere. Then it opens here with every tool.</p>
            </>
          )}
        </div>
      )}
      <form className="ide-picker-open" onSubmit={open}>
        <label className="ide-picker-label" htmlFor="ide-picker-id">Open by covenant id</label>
        <div className="ide-picker-field">
          <input id="ide-picker-id" className="ide-input" value={raw} onChange={(e) => { setRaw(e.target.value); setErr(''); }} placeholder="64 hex characters" spellCheck={false} autoComplete="off" aria-invalid={err ? 'true' : undefined} aria-describedby={err ? 'ide-picker-err' : undefined} />
          <button type="submit" className="ide-btn">Open</button>
        </div>
        {err ? <p id="ide-picker-err" className="ide-err" role="alert">{err}</p> : null}
      </form>
      <div className="ide-picker-acts">
        <Link className="ide-btn ide-btn-mint" to="/sandbox">Write a covenant in Build</Link>
        <Link className="ide-btn" to={buildClaimPath()}>Claim one made elsewhere</Link>
        <Link className="ide-btn ide-btn-quiet" to="/studio/my-covenants">My covenants</Link>
      </div>
    </section>
  );
}
