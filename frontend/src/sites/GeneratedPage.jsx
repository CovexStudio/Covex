// GeneratedPage.jsx (creator platform, D5 merge, owner t220u: tools only). When a project has no
// live site, Covex shows this page generated from the creator's own code: a card per coin with
// readouts from its state and each entry as an action. Calls are built from the compiled code by
// the generic call builder, signed in Covex Wallet, checked by the engine, then sent.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useWallet } from '../components/WalletContext';
import { ChainId } from '../components/ChainId.jsx';
import { extractSpec } from '../lib/covenantSpec/extract.js';
import { decodeState, siteModel, addressOfXonly } from '../lib/claim/claimModel.js';
import { recallRedeem } from '../lib/claim/liveRedeem.js';
import { getInstances, postHint } from '../lib/platform/api.js';
import { coinsOf, callRecord, hintOutputs } from '../lib/platform/generated.js';
import { kas } from '../lib/platform/txSign.js';
import ClaimCallPanel from './ClaimCallPanel.jsx';
import { ArgInput } from './ClaimedSite.jsx';
import { followedNames } from '../lib/platform/companions.js';

function Action({ a, address, rec, fields, state, coinValue, wallet, onSent, live, constants }) {
  const [vals, setVals] = useState({});
  return (
    <details className="cx-act" data-entry={a.name}>
      <summary aria-label={`Open ${a.label}`}>
        <span className="cx-act-name">{a.label}</span>
        <span className="cx-act-go">Open</span>
        <span className="cx-act-who">{a.keyless ? 'Anyone can call this when its rules hold.' : a.who || 'Needs a signature'}</span>
      </summary>
      <div className="cx-act-body">
        {a.when.length ? <ul className="cl-list">{a.when.map((w) => <li key={w}>{w}</li>)}</ul> : null}
        {a.effect.length ? <p className="cs-fine">{a.effect.join(' ')}</p> : null}
        {a.args.filter((p) => p.control !== 'sig').map((p) => <ArgInput key={p.name} p={p} vals={vals} setVals={setVals} me={address} />)}
        {a.args.some((p) => p.control === 'sig') ? <p className="cs-fine">Signed by your wallet when you tap Sign and check.</p> : null}
        <ClaimCallPanel a={a} vals={vals} claim={rec} fields={fields} state={state} coinValue={coinValue} wallet={wallet} onSent={onSent} live={live} constants={constants} />
      </div>
    </details>
  );
}

function CoinCard({ project, row, comp, spec, coin, wallet, onSent }) {
  const rec = useMemo(() => callRecord(row, comp, coin), [row, comp, coin]);
  const live = useMemo(() => ({ address: coin.address, hash: rec.script_hash, redeemHex: coin.redeem }), [coin, rec]);
  const constants = useMemo(() => Object.fromEntries((spec.constants || []).map((c) => [c.name, String(c.value)])), [spec]);
  const model = useMemo(() => {
    const fields = spec.fields || [];
    const state = decodeState(coin.redeem, rec.source_compile.state_span, fields);
    return { ...siteModel({ spec, claim: rec, state }), fields, state };
  }, [spec, coin, rec]);
  return (
    <article className="gp-coin">
      <header className="gp-coin-head">
        <span className="gp-coin-name">{row.name}</span>
        {coin.value !== null ? <span className="gp-coin-val">{kas(coin.value)}</span> : null}
      </header>
      <ChainId value={coin.covenant_id} label="Covenant id" />
      {model.readouts.length ? (
        <dl className="gp-reads">
          {model.readouts.map((r) => (
            <div key={r.name}><dt>{r.label}</dt><dd>{/^[0-9a-f]{64}$/.test(String(r.value)) ? <ChainId value={addressOfXonly(r.value) || String(r.value)} kind="address" /> : String(r.value)}</dd></div>
          ))}
        </dl>
      ) : null}
      <div className="cx-acts">
        {model.actions.map((a) => <Action key={a.name} a={a} address={wallet.address || ''} rec={rec} fields={model.fields} state={model.state} coinValue={coin.value || '0'} wallet={wallet} onSent={onSent} live={live} constants={constants} />)}
      </div>
    </article>
  );
}

export default function GeneratedPage({ project }) {
  const wallet = useWallet();
  const [inst, setInst] = useState(null);
  const load = useCallback(() => {
    const names = followedNames(project.record);
    Promise.all(names.map((n) => getInstances(project.id, undefined, n).catch(() => []))).then((l) => setInst(l.flat())).catch(() => setInst([]));
  }, [project]);
  useEffect(() => { load(); }, [load]);
  const onSent = useCallback((txid) => {
    // Track the new coins: read the transaction back, keep outputs whose script this browser just made.
    const tryHint = async (n) => {
      try {
        const r = await fetch(`https://api.kaspa.org/transactions/${encodeURIComponent(String(txid))}?resolve_previous_outpoints=no`, { headers: { accept: 'application/json' } });
        if (!r.ok) throw new Error('not yet');
        const tx = await r.json();
        const outputs = hintOutputs(project, tx.outputs, (h) => recallRedeem(h));
        if (outputs.length) await postHint({ project_id: project.id, txid: String(txid), outputs });
        load();
      } catch { if (n < 6) window.setTimeout(() => tryHint(n + 1), 4000); }
    };
    if (/^[0-9a-f]{64}$/i.test(String(txid || ''))) window.setTimeout(() => tryHint(0), 3000);
  }, [project, load]);
  const cards = useMemo(() => {
    if (!inst) return null;
    const out = [];
    for (const row of project.record.contracts || []) {
      const comp = project.compiled?.[row.name];
      if (!comp || !row.source) continue;
      let spec;
      try { spec = extractSpec(row.source); } catch { continue; }
      for (const coin of coinsOf(project, row.name, inst)) out.push({ row, comp, spec, coin });
    }
    return out;
  }, [project, inst]);
  return (
    <section className="gp-page" aria-label="Generated from the creator's code">
      <p className="ps-fine">The creator has not put an interface live, so this page is generated from their code. Every action is built from the compiled contract, shown in your wallet before you sign, and checked by the engine before it is sent.</p>
      {cards === null ? <p className="ps-fine">Reading the coins.</p> : !cards.length ? <p className="ps-fine">No coin of this project is open right now.</p> : cards.map((c) => <CoinCard key={c.coin.covenant_id} project={project} {...c} wallet={wallet} onSent={onSent} />)}
    </section>
  );
}
