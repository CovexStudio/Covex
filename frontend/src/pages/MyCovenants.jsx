import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChainId } from '../components/ChainId.jsx';
import { explorerTxUrl } from '../lib/explorer.js';
import { kas } from '../lib/platform/txSign.js';
import { listMine, forgetMine, keyOf, studioPathOf } from '../lib/platform/myCovenants.js';
import { listWorkspaces, readSession } from './studio-ide/ideApi.js';
import './deployOnKaspa.css';

const HEX64 = /^[0-9a-f]{64}$/;

export default function MyCovenants() {
  const [list, setList] = useState(() => listMine());
  const [saved, setSaved] = useState({ state: 'idle', rows: [] });
  useEffect(() => {
    const s = readSession();
    if (!s?.token) { setSaved({ state: 'signed-out', rows: [] }); return undefined; }
    let live = true;
    setSaved({ state: 'loading', rows: [] });
    listWorkspaces(s.token).then((rows) => {
      if (!live) return;
      const here = new Set(listMine().map(keyOf));
      const out = (Array.isArray(rows) ? rows : []).map((w) => ({ ...w, id: String(w.covenant || w.cid || w.id || '').toLowerCase() })).filter((w) => HEX64.test(w.id) && !here.has(w.id));
      setSaved({ state: 'ready', rows: out.sort((a, b) => (b.updated || 0) - (a.updated || 0)), address: s.address });
    }).catch(() => { if (live) setSaved({ state: 'error', rows: [] }); });
    return () => { live = false; };
  }, []);
  return (
    <main className="dk-page cx-mine-page" data-testid="my-covenants">
      <div className="dk-wrap">
        <p className="cx-eyebrow">Studio</p>
        <h1 className="dk-h1 h-display text-white light:text-slate-900" data-title-plain>My <span className="text-kaspa-green light:text-teal-700">covenants</span></h1>
        <section className="cx-surface" aria-label="About this list">
          <p className="dk-lead">Covenants you put on Kaspa or claimed in this browser. Open one in Studio to build its interface.</p>
          <div className="dk-choice"><Link className="cs-btn cs-btn-ghost" to="/studio/manage">My events: close and withdraw</Link></div>
        </section>
        {list.length ? (
          <ul className="dk-mine">
            {list.map((c) => (
              <li key={keyOf(c)}>
                <div className="dk-row">
                  <h2 className="dk-h2" data-title-plain>{c.contract || 'Covenant'}</h2>
                  <span className="dk-note">{c.sompi ? kas(BigInt(c.sompi)) : ''}</span>
                </div>
                <dl className="dk-facts">
                  {c.address ? <div className="dk-fact"><dt>Address</dt><dd><ChainId value={c.address} kind="address" /></dd></div> : null}
                  {c.txid ? <div className="dk-fact"><dt>Transaction</dt><dd><ChainId value={c.txid} /> <a className="dk-link" href={explorerTxUrl(c.txid)} target="_blank" rel="noreferrer">Explorer</a></dd></div> : null}
                </dl>
                <div className="dk-choice">
                  <Link className="cs-btn cs-btn-solid dk-primary" to={studioPathOf(c)}>Open in Studio</Link>
                  <button type="button" className="cs-btn cs-btn-ghost" onClick={() => { forgetMine(keyOf(c)); setList(listMine()); }}>Remove from list</button>
                </div>
              </li>
            ))}
          </ul>
        ) : saved.rows.length ? null : (
          <section className="dk-card cx-surface">
            <p className="dk-line">Nothing here yet. Write and compile a covenant in Build, then deploy it on Kaspa.</p>
            <div className="dk-choice"><Link className="cs-btn cs-btn-solid dk-primary" to="/sandbox">Open Build</Link></div>
          </section>
        )}
        {saved.rows.length ? (
          <>
            <h2 className="dk-h2" data-title-plain>Saved on Covex</h2>
            <p className="dk-lead">Projects saved with your Covex Wallet sign in. They follow the wallet to any device.</p>
            <ul className="dk-mine" data-testid="my-covenants-saved">
              {saved.rows.map((w) => (
                <li key={w.id}>
                  <div className="dk-row">
                    <h2 className="dk-h2" data-title-plain>{w.name || w.contract || 'Project'}</h2>
                    <span className="dk-note">{w.rev ? 'Revision ' + w.rev : ''}</span>
                  </div>
                  <dl className="dk-facts"><div className="dk-fact"><dt>Covenant</dt><dd><ChainId value={w.id} /></dd></div></dl>
                  <div className="dk-choice"><Link className="cs-btn cs-btn-solid dk-primary" to={'/studio/w/' + w.id}>Open in Studio</Link></div>
                </li>
              ))}
            </ul>
          </>
        ) : saved.state === 'signed-out' ? <p className="dk-line cx-surface">Sign in to Studio with Covex Wallet to see projects saved on Covex from other devices.</p> : null}
      </div>
    </main>
  );
}
