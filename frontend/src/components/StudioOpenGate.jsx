import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useWallet } from './WalletContext';
import { apiUrl } from '../lib/apiBase.js';
import { configHasPage, readStudioConfigByAlias } from '../lib/studioConfigAlias.js';
import { draftList, draftViewer, useDraftVisibility } from '../lib/draftVisibility.js';
import { listDrafts } from '../lib/platform/studioDrafts.js';
import { creatorStudioRows, shortCovenantId, studioPathFor } from '../lib/studioOpen.js';

const PRIMARY = { background: 'rgb(73,234,203)', color: '#04120e' };
const QUIET = { color: '#ffffff' };
const SHOWN = 6;

const STEPS = [
  ['1', 'Build', 'Write the covenant in SilverScript and compile it.'],
  ['2', 'Review & Fund', 'Test the spending paths and save your recovery files before approving funding.'],
  ['3', 'Design', 'After node acceptance, edit the interface for the funded covenant in Studio.'],
  ['4', 'Publish', 'Preview the page and approve the publication record with a separate signature.'],
];

async function getJson(path) {
  try {
    const res = await fetch(apiUrl(path), { headers: { accept: 'application/json' } });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function useCreatorCovenants(address) {
  // Scope the result to this visit, even after switching away and back.
  const visit = useMemo(() => ({address}), [address]);
  const [state, setState] = useState(null);
  useEffect(() => {
    if (!address) return;
    let live = true;
    (async () => {
      const payload = await getJson(`/covenants?network=mainnet&limit=50&creator=${encodeURIComponent(address)}`);
      if (!live) return;
      if (!payload) { setState({ visit, loading: false, rows: [], error: 'Covex could not read the covenants for this wallet. Paste an id below instead.' }); return; }
      const rows = creatorStudioRows(payload, 50);
      setState({ visit, loading: false, rows, error: '' });
      const named = await Promise.all(rows.map(async (row) => {
        const d = await readStudioConfigByAlias(row.id, getJson);
        const title = d && configHasPage(d) && typeof d.config?.name === 'string' ? d.config.name.trim() : '';
        return { ...row, title, hasPage: row.hasPage || configHasPage(d) };
      }));
      if (live) setState({ visit, loading: false, rows: named, error: '' });
    })();
    return () => { live = false; };
  }, [address, visit]);
  return state?.visit === visit ? state : {loading:!!address,rows:[],error:''};
}

// /studio with nothing open. Every way in is on this screen: the wallet's own
// covenants, a pasted id, or Build and Claim to make or claim one first.
export default function StudioOpenGate({ lastLockId = '' }) {
  const navigate = useNavigate();
  const wallet = useWallet();
  const { address } = wallet;
  const mine = useCreatorCovenants(address);
  const [raw, setRaw] = useState('');
  const [error, setError] = useState('');
  const [showAll, setShowAll] = useState(false);
  useDraftVisibility();
  const drafts = draftList('workspace',listDrafts(),draftViewer(wallet)) ?? [];
  const link = 'inline-flex min-h-11 items-center rounded-xl border border-white/15 px-4 text-[14px] font-semibold text-white hover:border-white/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60';
  const onOpen = (event) => {
    event.preventDefault();
    const path = studioPathFor(raw);
    if (!path) {
      setError('That is not a covenant id. Paste the 64-character id from the covenant page or Explore, for example 2b20f536...ed22:0.');
      return;
    }
    setError('');
    navigate(path);
  };
  return (
    <div className="covex-studio covex-studio-canvas relative flex min-h-0 flex-1 flex-col items-center justify-start bg-transparent px-4 pb-16 pt-8 sm:pt-14" data-studio-canvas data-studio-gate data-testid="studio-gate">
      <div className="cx-studio-gate cx-glass w-full max-w-2xl p-5 sm:p-8" role="region" aria-labelledby="studio-gate-title">
        <p className="cx-eyebrow">Studio</p>
        <h1 id="studio-gate-title" className="mt-3 text-[24px] sm:text-[30px] font-semibold leading-[1.1] tracking-[-0.025em] text-white">Studio opens one covenant.</h1>
        <p className="mt-2 text-[14px] leading-6 text-[#f7f8fa]">Studio designs the public page of one covenant. Pick one your wallet made, paste its id, or compile one in Build and design its interface before you fund it.</p>

        <div className="cx-studio-build mt-5 flex flex-col gap-3 rounded-2xl p-4 sm:flex-row sm:items-center" data-testid="studio-open-build">
          <p className="min-w-0 flex-1 text-[14px] leading-6 text-[#f7f8fa]">Write the covenant in SilverScript on Build and compile it. Design the interface straight away; the first coin is funded when you deploy to Covex.</p>
          <Link to="/sandbox" className={`${link} shrink-0 justify-center border-transparent font-bold`} style={PRIMARY} data-testid="studio-open-build-link">Open Build</Link>
        </div>

        {drafts.length ? (
          <div className="mt-5" data-testid="studio-drafts">
            <h2 className="text-[12px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8]">Drafts not funded yet</h2>
            <ul className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-2">
              {drafts.slice(0, SHOWN).map((d) => (
                <li key={d.id} className="min-w-0">
                  <Link to={`/studio/w/${d.id}`} className="flex min-h-11 w-full min-w-0 items-center justify-between gap-3 rounded-xl border border-white/10 px-3 py-2 text-left text-white hover:border-white/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60">
                    <span className="min-w-0 truncate text-[14px] font-semibold">{d.contract || 'Covenant'}</span>
                    <span className="shrink-0 text-[13px] text-[#f7f8fa]">Draft</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {lastLockId ? (
          <p className="mt-4">
            <Link to={`/covenant/${lastLockId}/studio`} className={`${link} border-transparent font-bold`} style={PRIMARY} data-testid="studio-open-last">Open the covenant from this session</Link>
          </p>
        ) : null}

        <form className="mt-5" onSubmit={onOpen} aria-label="Open a covenant in Studio" noValidate>
          <label htmlFor="studio-open-id" className="block text-[12px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8]">Covenant id</label>
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
            <input
              id="studio-open-id"
              data-testid="studio-open-id"
              value={raw}
              onChange={(e) => { setRaw(e.target.value); if (error) setError(''); }}
              placeholder="Covenant id or page link"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? 'studio-open-error' : undefined}
              className="min-h-11 w-full min-w-0 rounded-xl border border-white/15 bg-transparent px-3 font-mono text-[14px] text-white outline-none placeholder:text-[#f7f8fa]/55 focus-visible:ring-2 focus-visible:ring-white/60"
            />
            <button type="submit" data-testid="studio-open-submit" className={`${link} shrink-0 justify-center border-transparent font-bold`} style={PRIMARY}>Open in Studio</button>
          </div>
          {error ? <p id="studio-open-error" role="alert" className="mt-2 text-[13px] text-[#e8af34]">{error}</p> : null}
        </form>

        <div className="mt-5" aria-live="polite">
          <h2 className="text-[12px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8]">Your covenants</h2>
          {!address ? (
            <p className="mt-2 text-[14px] leading-6 text-[#f7f8fa]">Connect the wallet that made a covenant and its covenants are listed here.</p>
          ) : mine.loading && !mine.rows.length ? (
            <div className="mt-3 grid gap-2" role="status">
              <span className="sr-only">Reading the covenants this wallet made</span>
              <span className="cx-skel block h-12" aria-hidden="true" />
              <span className="cx-skel block h-12 opacity-70" aria-hidden="true" />
            </div>
          ) : mine.error ? (
            <p className="mt-2 text-[14px] text-[#e8af34]" role="alert">{mine.error}</p>
          ) : mine.rows.length ? (
            <ul className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-2" aria-label="Covenants this wallet made" data-testid="studio-mine-list">
              {(showAll ? mine.rows : mine.rows.slice(0, SHOWN)).map((row) => (
                <li key={row.id} className="min-w-0">
                  <Link
                    to={`/covenant/${row.id}/studio`}
                    className="flex min-h-11 w-full min-w-0 items-center justify-between gap-3 rounded-xl border border-white/10 px-3 py-2 text-left hover:border-white/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                    data-testid="studio-mine-link"
                    data-covenant-id={row.id}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-[14px] font-semibold text-white">{row.title || shortCovenantId(row.id)}</span>
                      <span className="block truncate text-[12px] text-[#f7f8fa]/80">{row.title ? `${shortCovenantId(row.id)}, ` : ''}{row.amount} KAS{row.category ? `, ${row.category}` : ''}</span>
                    </span>
                    <span className="shrink-0 text-[12px] font-semibold" style={{ color: row.hasPage ? 'rgb(73,234,203)' : 'rgba(247,248,250,0.8)' }}>{row.hasPage ? 'Page published' : 'No page yet'}</span>
                  </Link>
                </li>
              ))}
              {mine.rows.length > SHOWN ? (
                <li>
                  <button type="button" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll} data-testid="studio-mine-more" className="min-h-11 text-[13px] font-semibold" style={{ color: 'rgb(73,234,203)' }}>
                    {showAll ? 'Show fewer' : `Show all ${mine.rows.length}`}
                  </button>
                </li>
              ) : null}
            </ul>
          ) : (
            <p className="mt-2 text-[14px] leading-6 text-[#f7f8fa]">This wallet has not made a covenant yet. Build one, then come back.</p>
          )}
        </div>


        <ol className="mt-7 grid gap-2.5 sm:grid-cols-4" aria-label="How a covenant gets a page">
          {STEPS.map(([n, title, detail]) => (
            <li key={n} className="cx-step min-w-0">
              <p className="font-mono text-[12px] font-bold" style={{ color: 'rgb(73,234,203)' }}>{n}</p>
              <p className="mt-1 text-[14px] font-semibold text-white">{title}</p>
              <p className="mt-1 text-[12px] leading-5 text-[#f7f8fa]/85">{detail}</p>
            </li>
          ))}
        </ol>

        <div className="mt-6 flex flex-wrap gap-2">
          <Link to="/sandbox" className={link} style={QUIET} data-gate-build data-testid="studio-gate-build">Build</Link>
          <Link to="/sandbox#claim" className={link} style={QUIET} data-gate-claim data-testid="studio-gate-claim">Claim in Build</Link>
        </div>
      </div>
    </div>
  );
}

