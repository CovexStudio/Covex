import { quietErr } from './ideTx.js';
import { usePick } from './ideBus.js';
import IdeNeedSource from './IdeNeedSource.jsx';
import { useMemo, useState } from 'react';
import { normalizeRule, evalExpr, keeperPlan, keylessBody } from '../../lib/platform/keeper.js';
import { blankFeed, blankSigner, feedProblem, feedsProblem, signerLabel, FEED_MAX_SIGNERS } from '../../lib/platform/oracleFeed.js';
import { attestOk, ATTEST_HASHES } from '../../lib/platform/attest.js';
import { getAttestations } from '../../lib/platform/api.js';
import { decodeState } from '../../lib/platform/codec.js';
import { entryList, coinOf, sendBody } from './ideTx.js';
import { kasText } from './ideChain.js';

const OPS = ['>=', '>', '==', '!=', '<=', '<'];
const WORDS = ['value', 'fee', 'tip_daa', 'coin_daa'];

export function projectOf(facts, steps = []) {
  if (!facts?.scriptHex) return null;
  const off = facts.stateOffset * 2; const end = (facts.stateOffset + facts.stateLen) * 2;
  return {
    compiled: { [facts.contract]: { entries: facts.entryAbi || {}, state_fields: facts.fields || [], state_len: facts.stateLen, code_prefix_hex: facts.scriptHex.slice(0, off), code_suffix_hex: facts.scriptHex.slice(end) } },
    record: { contracts: [{ name: facts.contract }], steps },
  };
}

export function cleanSteps(facts, steps) {
  const byName = { [facts.contract]: { entries: facts.entryAbi || {} } };
  return (steps || []).map((r) => normalizeRule({ ...r, contract: facts.contract }, byName));
}

function instOf(facts, coin) {
  if (!coin) return null;
  const off = facts.stateOffset * 2; const end = (facts.stateOffset + facts.stateLen) * 2;
  return { contract: facts.contract, covenant_id: coin.covenant_id, txid: coin.txid, index: coin.index, value: coin.value_sompi, state_hex: facts.stateLen ? coin.redeem_hex.slice(off, end) : '', daa: coin.daa_score || 0, unspent: true };
}

function blankRule(entry) {
  return { label: '', entry: entry?.raw || '', args: (entry?.params || []).map(() => '0'), when: [{ left: 'tip_daa', op: '>=', right: 'coin_daa + 600' }], outputs: [{ to: 'self', value: 'value - fee', state: {} }], budget: 10, fee: '200000' };
}

function Expr({ value, onChange, label, words }) {
  return (
    <div className="ide-expr">
      <input className="ide-input ide-mono" value={value} spellCheck="false" aria-label={label} onChange={(e) => onChange(e.target.value)} />
      <div className="ide-expr-words" aria-label={'Words for ' + label}>
        {words.map((w) => <button key={w} type="button" className="ide-chip ide-chip-s" onClick={() => onChange((value ? value + ' ' : '') + w)}>{w}</button>)}
      </div>
    </div>
  );
}

function RuleEditor({ facts, rule, onChange, onDone, onDelete }) {
  const entries = entryList(facts).filter((e) => !e.signs);
  const fieldNames = (facts.fields || []).map((f) => f.name);
  const words = [...WORDS, ...fieldNames.map((f) => 'state.' + f)];
  const ent = entries.find((e) => e.raw === rule.entry);
  let problem = '';
  try { cleanSteps(facts, [rule]); } catch (e) { problem = String(e.message || e); }
  const set = (patch) => onChange({ ...rule, ...patch });
  const keyFields = (facts.fields || []).filter((f) => (f.type?.kind || f.type) === 'pubkey').map((f) => 'state.' + f.name);
  return (
    <div className="ide-card ide-stack ide-gap-s">
      <label className="ide-field"><span>Name</span><input className="ide-input" maxLength={40} value={rule.label} placeholder="Close the round" onChange={(e) => set({ label: e.target.value })} /></label>
      <label className="ide-field"><span>Entry it runs</span>
        <select className="ide-input" value={rule.entry} onChange={(e) => { const x = entries.find((y) => y.raw === e.target.value); set({ entry: e.target.value, args: (x?.params || []).map(() => '0') }); }}>
          <option value="">Pick an entry</option>
          {entries.map((e) => <option key={e.raw} value={e.raw}>{e.label}</option>)}
        </select>
      </label>
      {!entries.length ? <p className="ide-fine">Every entry needs a signature, so only its signer can run it. Steps run entries that need no key.</p> : null}
      {ent?.params.map((p, k) => (
        <label key={p.name} className="ide-field"><span>{p.name}, {p.label}</span>
          {p.parsed.kind === 'int' ? <Expr value={rule.args[k] ?? ''} label={p.name} words={words} onChange={(v) => { const a = [...rule.args]; a[k] = v; set({ args: a }); }} />
            : <input className="ide-input ide-mono" value={rule.args[k] ?? ''} placeholder="hex, or state.field" onChange={(e) => { const a = [...rule.args]; a[k] = e.target.value.trim(); set({ args: a }); }} />}
        </label>
      ))}
      <h3 className="ide-h3">Due when</h3>
      {rule.when.map((w, i) => (
        <div key={i} className="ide-cond">
          <Expr value={w.left} label={'Condition ' + (i + 1) + ' left'} words={words} onChange={(v) => set({ when: rule.when.map((x, k) => (k === i ? { ...x, left: v } : x)) })} />
          <select className="ide-input ide-op" aria-label={'Condition ' + (i + 1) + ' compare'} value={w.op} onChange={(e) => set({ when: rule.when.map((x, k) => (k === i ? { ...x, op: e.target.value } : x)) })}>{OPS.map((o) => <option key={o} value={o}>{o}</option>)}</select>
          <Expr value={w.right} label={'Condition ' + (i + 1) + ' right'} words={words} onChange={(v) => set({ when: rule.when.map((x, k) => (k === i ? { ...x, right: v } : x)) })} />
          {rule.when.length > 1 ? <button type="button" className="ide-chip" onClick={() => set({ when: rule.when.filter((_, k) => k !== i) })}>Remove</button> : null}
        </div>
      ))}
      {rule.when.length < 8 ? <button type="button" className="ide-btn ide-btn-sm" onClick={() => set({ when: [...rule.when, { left: 'value', op: '>', right: '0' }] })}>Add a condition</button> : null}
      <h3 className="ide-h3">Outputs</h3>
      {rule.outputs.map((o, i) => (
        <div key={i} className="ide-card ide-stack ide-gap-s">
          <label className="ide-field"><span>Goes to</span>
            <select className="ide-input" value={o.to.startsWith('key:') ? 'key:' : o.to.startsWith('script:') ? 'script:' : o.to} onChange={(e) => set({ outputs: rule.outputs.map((x, k) => (k === i ? { ...x, to: e.target.value === 'key:' ? 'key:' + '00'.repeat(32) : e.target.value === 'script:' ? 'script:51' : e.target.value } : x)) })}>
              <option value="self">This covenant, next state</option>
              {keyFields.map((f) => <option key={f} value={f}>The key in {f}</option>)}
              <option value="key:">A key</option>
              <option value="script:">A script</option>
            </select>
          </label>
          {o.to.startsWith('key:') || o.to.startsWith('script:') ? <input className="ide-input ide-mono" aria-label="Key or script hex" value={o.to.replace(/^(key|script):/, '')} onChange={(e) => set({ outputs: rule.outputs.map((x, k) => (k === i ? { ...x, to: (o.to.startsWith('key:') ? 'key:' : 'script:') + e.target.value.trim().toLowerCase() } : x)) })} /> : null}
          <label className="ide-field"><span>Amount in sompi</span><Expr value={o.value} label={'Output ' + (i + 1) + ' amount'} words={words} onChange={(v) => set({ outputs: rule.outputs.map((x, k) => (k === i ? { ...x, value: v } : x)) })} /></label>
          {o.to === 'self' && fieldNames.length ? (
            <div className="ide-stack ide-gap-s">
              {fieldNames.map((f) => (
                <label key={f} className="ide-field"><span>Next {f}</span><Expr value={o.state?.[f] ?? ''} label={'Next ' + f} words={words} onChange={(v) => { const s2 = { ...(o.state || {}) }; if (v.trim()) s2[f] = v; else delete s2[f]; set({ outputs: rule.outputs.map((x, k) => (k === i ? { ...x, state: s2 } : x)) }); }} /></label>
              ))}
            </div>
          ) : null}
          {rule.outputs.length > 1 ? <button type="button" className="ide-chip" onClick={() => set({ outputs: rule.outputs.filter((_, k) => k !== i) })}>Remove output</button> : null}
        </div>
      ))}
      {rule.outputs.length < 8 ? <button type="button" className="ide-btn ide-btn-sm" onClick={() => set({ outputs: [...rule.outputs, { to: 'key:' + '00'.repeat(32), value: '0', state: {} }] })}>Add an output</button> : null}
      <div className="ide-grid2">
        <label className="ide-field"><span>Compute budget</span><input className="ide-input ide-mono" inputMode="numeric" value={rule.budget} onChange={(e) => set({ budget: Number(e.target.value.replace(/\D/g, '') || 0) })} /></label>
        <label className="ide-field"><span>Network fee, sompi</span><input className="ide-input ide-mono" inputMode="numeric" value={rule.fee} onChange={(e) => set({ fee: e.target.value.replace(/\D/g, '') })} /></label>
      </div>
      {problem ? <p className="ide-warn" role="alert">{problem}</p> : <p className="ide-ok">Ready. Anyone can run this step when it is due.</p>}
      <div className="ide-row">
        <button type="button" className="ide-btn ide-btn-mint ide-btn-sm" onClick={onDone}>Done</button>
        <button type="button" className="ide-btn ide-btn-sm ide-btn-danger" onClick={onDelete}>Delete step</button>
      </div>
    </div>
  );
}

function evalSide(src, env) { try { return String(evalExpr(src, env)); } catch (e) { return 'cannot read'; } }

function Runner({ facts, steps, coin, tip, log }) {
  const [busy, setBusy] = useState('');
  const [out, setOut] = useState({});
  const inst = coin ? instOf(facts, coin) : null;
  let state = {};
  try { state = inst?.state_hex ? decodeState(facts.fields || [], inst.state_hex) : {}; } catch { state = {}; }
  const project = projectOf(facts, steps);
  if (!steps.length) return <p className="ide-fine">Write a step first. The runner shows when each one is due on the coin now.</p>;
  if (!inst) return <p className="ide-fine">There is no coin to check yet.</p>;
  const env = { value: BigInt(inst.value || 0), fee: 0n, tip_daa: BigInt(tip?.daa || 0), coin_daa: BigInt(inst.daa || 0), state };
  const act = async (i, rule, checkOnly) => {
    setBusy(i + (checkOnly ? 'c' : 's'));
    try {
      const clean = cleanSteps(facts, [rule])[0];
      const plan = keeperPlan(project, clean, inst, tip);
      const r = await sendBody(keylessBody(plan, { checkOnly }), checkOnly);
      setOut((o) => ({ ...o, [i]: { ok: !r.refused, text: r.refused ? r.message : checkOnly ? 'Kaspa would accept this step.' : 'Sent. Transaction ' + r.txid } }));
      log(r.refused ? 'error' : 'ok', (rule.label || rule.entry) + ': ' + (r.refused ? r.message : checkOnly ? 'would be accepted' : 'sent ' + r.txid));
    } catch (e) { if (!quietErr(e)) setOut((o) => ({ ...o, [i]: { ok: false, text: String(e.message || e) } })); } finally { setBusy(''); }
  };
  return (
    <div className="ide-stack">
      {steps.map((rule, i) => {
        const e2 = { ...env, fee: BigInt(/^\d+$/.test(String(rule.fee)) ? rule.fee : 0) };
        const rows = rule.when.map((w) => { const l = evalSide(w.left, e2); const r = evalSide(w.right, e2); let ok = false; try { const a = BigInt(l); const b = BigInt(r); ok = w.op === '==' ? a === b : w.op === '!=' ? a !== b : w.op === '>=' ? a >= b : w.op === '<=' ? a <= b : w.op === '>' ? a > b : a < b; } catch { ok = false; } return { w, l, r, ok }; });
        const due = rows.every((x) => x.ok);
        return (
          <div key={i} className="ide-card ide-stack ide-gap-s">
            <div className="ide-row ide-between"><strong>{rule.label || rule.entry}</strong><span className={'ide-pill' + (due ? ' is-ok' : '')}>{due ? 'Due now' : 'Not due'}</span></div>
            <ul className="ide-conds">{rows.map((x, k) => <li key={k} className={x.ok ? 'is-ok' : 'is-no'}><code>{x.w.left}</code> <span className="ide-mono">{x.l}</span> {x.w.op} <code>{x.w.right}</code> <span className="ide-mono">{x.r}</span></li>)}</ul>
            <div className="ide-row">
              <button type="button" className="ide-btn ide-btn-sm" disabled={!!busy} onClick={() => act(i, rule, true)}>{busy === i + 'c' ? 'Checking' : 'Check with Kaspa'}</button>
              <button type="button" className="ide-btn ide-btn-sm ide-btn-mint" disabled={!!busy || !due || coin?.simulated} onClick={() => act(i, rule, false)}>{busy === i + 's' ? 'Sending' : 'Run now'}</button>
            </div>
            {out[i] ? <p className={out[i].ok ? 'ide-ok' : 'ide-warn'}>{out[i].text}</p> : null}
          </div>
        );
      })}
      <p className="ide-fine">A step needs no key: the covenant script is the only judge and the fee comes out of the coin. Visitors' browsers run due steps on your event page.</p>
    </div>
  );
}

function Vault({ meta, setMeta, roots }) {
  const pick = meta.fee_vault || '';
  return (
    <div className="ide-stack">
      <p className="ide-fine">The fee vault is the covenant coin where your event collects its fees. It shows on the event details so everyone can see where fees go.</p>
      <div className="ide-stack ide-gap-s" role="radiogroup" aria-label="Fee vault">
        <button type="button" role="radio" aria-checked={!pick} className={'ide-option' + (!pick ? ' is-on' : '')} onClick={() => setMeta((m) => ({ ...m, fee_vault: '' }))}><strong>No fee vault</strong><span className="ide-fine">Fees stay inside the covenant rules.</span></button>
        {roots.map((r) => (
          <button key={r.covenant_id} type="button" role="radio" aria-checked={pick === r.covenant_id} className={'ide-option' + (pick === r.covenant_id ? ' is-on' : '')} onClick={() => setMeta((m) => ({ ...m, fee_vault: r.covenant_id }))}>
            <strong>{r.contract}</strong><span className="ide-fine ide-mono">{r.covenant_id.slice(0, 10)}…{r.covenant_id.slice(-6)}{r.sompi ? ', ' + kasText(r.sompi) : ''}</span>
          </button>
        ))}
      </div>
      {!roots.length ? <p className="ide-fine">Your covenant needs a funded coin before it can be the fee vault.</p> : null}
      <p className="ide-fine">The choice is signed with the event when you deploy.</p>
    </div>
  );
}

function FeedEditor({ feed, onChange, onDone, onDelete }) {
  const set = (patch) => onChange({ ...feed, ...patch });
  const problem = feedProblem(feed);
  const [probe, setProbe] = useState({ message: '', signature: '', result: '' });
  const test = () => {
    try {
      const ok = feed.signers.some((s) => s.key && attestOk(probe.message, probe.signature.trim(), s.key.trim(), feed.hash));
      setProbe((p) => ({ ...p, result: ok ? 'Signed by one of the feed keys.' : 'No feed key signed this reading.' }));
    } catch (e) { setProbe((p) => ({ ...p, result: String(e.message || e) })); }
  };
  return (
    <div className="ide-card ide-stack ide-gap-s">
      <label className="ide-field"><span>Name</span><input className="ide-input" value={feed.name} maxLength={40} placeholder="kas-usd" onChange={(e) => set({ name: e.target.value.trim() })} /></label>
      <label className="ide-field"><span>What it reports</span><input className="ide-input" value={feed.what} maxLength={100} placeholder="KAS price in US dollars" onChange={(e) => set({ what: e.target.value })} /></label>
      <label className="ide-field"><span>Where readings come from</span><input className="ide-input ide-mono" value={feed.sourceUrl} placeholder="https://" onChange={(e) => set({ sourceUrl: e.target.value.trim() })} /></label>
      <div className="ide-grid2">
        <label className="ide-field"><span>Message path</span><input className="ide-input ide-mono" value={feed.messagePath} onChange={(e) => set({ messagePath: e.target.value.trim() })} /></label>
        <label className="ide-field"><span>Signature path</span><input className="ide-input ide-mono" value={feed.signaturePath} onChange={(e) => set({ signaturePath: e.target.value.trim() })} /></label>
      </div>
      <div className="ide-seg" role="radiogroup" aria-label="Hash">{ATTEST_HASHES.map((h) => <button key={h} type="button" role="radio" aria-checked={feed.hash === h} className={'ide-seg-btn' + (feed.hash === h ? ' is-on' : '')} onClick={() => set({ hash: h })}>{h}</button>)}</div>
      <h3 className="ide-h3">Signer keys</h3>
      {feed.signers.map((s, i) => (
        <div key={i} className="ide-row ide-nowrap-row">
          <input className="ide-input ide-mono ide-grow" value={s.key} aria-label={'Key of ' + signerLabel(feed, i)} placeholder="32 byte key in hex" onChange={(e) => set({ signers: feed.signers.map((x, k) => (k === i ? { ...x, key: e.target.value.trim() } : x)) })} />
          {feed.signers.length > 1 ? <button type="button" className="ide-chip" onClick={() => set({ signers: feed.signers.filter((_, k) => k !== i) })}>Remove</button> : null}
        </div>
      ))}
      {feed.signers.length < FEED_MAX_SIGNERS ? <button type="button" className="ide-btn ide-btn-sm" onClick={() => set({ signers: [...feed.signers, blankSigner()] })}>Add a signer</button> : null}
      {feed.signers.length > 1 ? <label className="ide-field"><span>Signers needed</span><input className="ide-input ide-mono" inputMode="numeric" value={feed.threshold} onChange={(e) => set({ threshold: Number(e.target.value.replace(/\D/g, '') || 1) })} /></label> : null}
      <details className="ide-details"><summary>Check a reading</summary>
        <div className="ide-stack ide-gap-s">
          <label className="ide-field"><span>Message</span><input className="ide-input ide-mono" value={probe.message} onChange={(e) => setProbe({ ...probe, message: e.target.value, result: '' })} /></label>
          <label className="ide-field"><span>Signature hex</span><input className="ide-input ide-mono" value={probe.signature} onChange={(e) => setProbe({ ...probe, signature: e.target.value, result: '' })} /></label>
          <button type="button" className="ide-btn ide-btn-sm" onClick={test}>Check the signature</button>
          {probe.result ? <p className="ide-fine" role="status">{probe.result}</p> : null}
        </div>
      </details>
      {problem ? <p className="ide-warn">{problem}</p> : <p className="ide-ok">Ready.</p>}
      <div className="ide-row">
        <button type="button" className="ide-btn ide-btn-mint ide-btn-sm" onClick={onDone}>Done</button>
        <button type="button" className="ide-btn ide-btn-sm ide-btn-danger" onClick={onDelete}>Delete feed</button>
      </div>
    </div>
  );
}

function Feeds({ meta, setMeta }) {
  const feeds = meta.feeds || [];
  const [open, setOpen] = useState(-1);
  const [live, setLive] = useState({});
  const setFeeds = (next) => setMeta((m) => ({ ...m, feeds: next }));
  const problem = feeds.length ? feedsProblem(feeds) : '';
  const read = async (f) => {
    if (!meta.event_id) { setLive((l) => ({ ...l, [f.name]: 'Deploy first. Then readings for this feed show here.' })); return; }
    try {
      const r = await getAttestations(meta.event_id, signerLabel(f, 0));
      const list = r?.attestations || r?.items || [];
      setLive((l) => ({ ...l, [f.name]: list.length ? list.length + ' readings on Covex. Newest: ' + String(list[0]?.message || '').slice(0, 80) : 'No readings yet.' }));
    } catch (e) { setLive((l) => ({ ...l, [f.name]: String(e.message || e) })); }
  };
  return (
    <div className="ide-stack">
      <p className="ide-fine">Facts are signed readings from the world, such as a price or a score. Your covenant checks the signature, so only the keys you list here can report.</p>
      {feeds.map((f, i) => (open === i ? (
        <FeedEditor key={i} feed={f} onChange={(x) => setFeeds(feeds.map((y, k) => (k === i ? x : y)))} onDone={() => setOpen(-1)} onDelete={() => { setFeeds(feeds.filter((_, k) => k !== i)); setOpen(-1); }} />
      ) : (
        <div key={i} className="ide-card ide-stack ide-gap-s">
          <div className="ide-row ide-between"><strong>{f.name || 'Unnamed feed'}</strong><span className="ide-fine">{f.signers.length} {f.signers.length === 1 ? 'signer' : 'signers'}</span></div>
          {f.what ? <p className="ide-fine">{f.what}</p> : null}
          <div className="ide-row"><button type="button" className="ide-btn ide-btn-sm" onClick={() => setOpen(i)}>Edit</button><button type="button" className="ide-btn ide-btn-sm" onClick={() => read(f)}>Readings</button></div>
          {live[f.name] ? <p className="ide-fine" role="status">{live[f.name]}</p> : null}
        </div>
      )))}
      <button type="button" className="ide-btn ide-btn-sm" onClick={() => { setFeeds([...feeds, blankFeed()]); setOpen(feeds.length); }}>Add a feed</button>
      {problem ? <p className="ide-warn">{problem}</p> : null}
    </div>
  );
}

export default function IdeSteps({ factsBusy, factsErr, facts, coin: liveCoin, root, cid, tip, meta, setMeta, log, roots = [], sim }) {
  const [tab, setTab] = useState('rules');
  usePick('steps', setTab);
  const [open, setOpen] = useState(-1);
  const steps = meta.steps || [];
  const coin = useMemo(() => (sim?.coin ? sim.coin : coinOf(liveCoin, root, facts, cid)), [sim, liveCoin, root, facts, cid]);
  const setSteps = (next) => setMeta((m) => ({ ...m, steps: next }));
  if (!facts) return <IdeNeedSource tool="Steps" coin={coin} cid={cid} busy={factsBusy} err={factsErr} />;
  const entries = entryList(facts);
  let bad = 0;
  steps.forEach((r) => { try { cleanSteps(facts, [r]); } catch { bad += 1; } });
  const TABS = [['rules', 'Steps'], ['run', 'Runner'], ['vault', 'Fee vault'], ['feeds', 'Facts']];
  return (
    <div className="ide-pad ide-stack">
      <div className="ide-seg ide-seg-scroll" role="tablist" aria-label="Steps tools">
        {TABS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={'ide-seg-btn' + (tab === k ? ' is-on' : '')} onClick={() => setTab(k)}>{l}{k === 'rules' && steps.length ? ' (' + steps.length + ')' : ''}{k === 'feeds' && (meta.feeds || []).length ? ' (' + meta.feeds.length + ')' : ''}</button>)}
      </div>
      {tab === 'rules' ? (
        <div className="ide-stack">
          <p className="ide-fine">A step is an entry anyone may run once its conditions hold, for example closing a round after a deadline. You write the rule here and it is signed with the event when you deploy.</p>
          {steps.map((r, i) => (open === i ? (
            <RuleEditor key={i} facts={facts} rule={r} onChange={(x) => setSteps(steps.map((y, k) => (k === i ? x : y)))} onDone={() => setOpen(-1)} onDelete={() => { setSteps(steps.filter((_, k) => k !== i)); setOpen(-1); }} />
          ) : (
            <button key={i} type="button" className="ide-option" onClick={() => setOpen(i)}>
              <strong>{r.label || entries.find((e) => e.raw === r.entry)?.label || 'New step'}</strong>
              <span className="ide-fine">{r.when.length} {r.when.length === 1 ? 'condition' : 'conditions'}, {r.outputs.length} {r.outputs.length === 1 ? 'output' : 'outputs'}</span>
            </button>
          )))}
          {steps.length < 64 ? <button type="button" className="ide-btn ide-btn-sm" onClick={() => { setSteps([...steps, blankRule(entries.find((e) => !e.signs))]); setOpen(steps.length); }}>Add a step</button> : null}
          {bad ? <p className="ide-warn">{bad} {bad === 1 ? 'step needs' : 'steps need'} a fix before deploy.</p> : null}
        </div>
      ) : null}
      {tab === 'run' ? <Runner facts={facts} steps={steps} coin={coin} tip={tip} log={log} /> : null}
      {tab === 'vault' ? <Vault meta={meta} setMeta={setMeta} roots={roots} /> : null}
      {tab === 'feeds' ? <Feeds meta={meta} setMeta={setMeta} /> : null}
    </div>
  );
}
