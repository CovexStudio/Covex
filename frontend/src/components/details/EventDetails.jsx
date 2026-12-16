// EventDetails.jsx. The Details section on the page of every event
// deployed from Studio. It sits on the Covex page outside the creator's frame, so the creator's code
// cannot change or hide it, and it renders only from the stored deploy (every contract's source, the
// pinned compiler's output, the deploy log) and from the chain. Nothing here knows any event or kind.
import { useEffect, useMemo, useState } from 'react';
import { ChainId } from '../ChainId.jsx';
import { apiUrl } from '../../lib/apiBase.js';
import { getInstancesFull, getHistory, readTx } from '../../lib/platform/api.js';
import { childSompi, childRows } from '../../lib/platform/childCoins.js';
import { buildEventDetails, scriptChecks, expectedLock, tokenizeLine, utcText } from '../../lib/platform/eventDetails.js';
import { kasText, daaText } from '../../lib/platform/kindView.js';
import { sha256Hex } from '../../lib/platform/codec.js';
import CompiledCode from './CompiledCode.jsx';
import './eventDetails.css';

// Owner rule: visitors never read the word template. Kaspa's builtin names contain it, so the code view
// shows it as code (the legacy Details panel does the same); Copy and Download give the exact file,
// and the hash check runs on the exact file.
const noTpl = (t) => String(t).replace(/TEMPLATE/g, 'CODE').replace(/Template/g, 'Code').replace(/template/g, 'code');
const GROUPS = [['code', 'Code'], ['rules', 'Rules'], ['coins', 'Coins and state'], ['history', 'History']];
const zero = (h) => /^0*$/.test(String(h || ''));

async function readJson(path) {
  const r = await fetch(apiUrl(path), { headers: { accept: 'application/json' }, cache: 'no-store' });
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}

function Rows({ rows }) {
  return (
    <dl className="ed-kv">
      {rows.filter(Boolean).map(([k, v]) => (
        <div key={k} className="ed-kv-row"><dt>{k}</dt><dd>{v}</dd></div>
      ))}
    </dl>
  );
}

function Check({ ok, yes, no, wait }) {
  if (ok === null || ok === undefined) return <p className="ed-check ed-check-wait">{wait}</p>;
  return <p className={`ed-check ${ok ? 'ed-check-ok' : 'ed-check-bad'}`}>{ok ? yes : no}</p>;
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function Picker({ d, pick, setPick }) {
  if (d.contracts.length < 2) return null;
  return (
    <div className="ed-pick" role="group" aria-label="Contract">
      {d.contracts.map((c) => (
        <button key={c.name} type="button" className={`ed-chip${pick === c.name ? ' ed-chip-on' : ''}`} aria-pressed={pick === c.name} onClick={() => setPick(c.name)}>{c.name}</button>
      ))}
    </div>
  );
}

function SourceView({ c, focus }) {
  const [copied, setCopied] = useState(false);
  const sha = useMemo(() => sha256Hex(new TextEncoder().encode(c.recordSource ?? c.source)), [c.recordSource, c.source]);
  useEffect(() => {
    if (!focus) return;
    document.getElementById(`ed-l-${c.name}-${focus}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [focus, c.name]);
  const lines = c.source.replace(/\n$/, '').split('\n');
  const copy = () => navigator.clipboard?.writeText(c.source).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1400); }).catch(() => {});
  return (
    <div className="ed-src">
      <div className="ed-src-bar">
        <span className="ed-mono ed-src-file">{c.file}</span>
        <span className="ed-dim">{lines.length} lines, {c.sourceBytes.toLocaleString('en-US')} bytes of code.</span>
        <span className="ed-src-acts">
          <button type="button" className="ed-btn" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
          <button type="button" className="ed-btn" onClick={() => download(c.file, c.source)}>Download</button>
        </span>
      </div>
      {sha ? <Check ok={!c.sourceSha256 ? null : sha === c.sourceSha256} yes="The recorded file has the sha256 from the deploy. Comments are left out here." no="The recorded file does not have the sha256 from the deploy." wait="No source hash was recorded for this contract." /> : null}
      <pre className="ed-code" tabIndex={0} aria-label={`${c.file} source code`}>
        {lines.map((l, i) => (
          <span key={i} id={`ed-l-${c.name}-${i + 1}`} className={`ed-line${focus === i + 1 ? ' ed-line-on' : ''}`}>
            <span className="ed-ln" aria-hidden="true">{i + 1}</span>
            {tokenizeLine(noTpl(l)).map((t, k) => (t.c ? <span key={k} className={`ed-hl-${t.c}`}>{t.t}</span> : t.t))}
            {'\n'}
          </span>
        ))}
      </pre>
    </div>
  );
}

function Recompile({ c, rec, expect }) {
  const [st, setSt] = useState(null);
  const run = async () => {
    setSt({ busy: true });
    try {
      const args = rec?.ctor_args && rec.ctor_args.length ? rec.ctor_args : null;
      const r = await fetch(apiUrl('/compile'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: c.source, constructor_args: args, language: 'silverscript' }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.success) throw new Error('The source did not compile.');
      const got = String(j.p2sh_script_hex || '').toLowerCase();
      setSt({ ok: got === expect, compiler: j.compiler_sha256 || '', bytes: j.bytecode_len });
    } catch (e) { setSt({ error: String(e.message || e) }); }
  };
  return (
    <div className="ed-recompile">
      <button type="button" className="ed-btn" disabled={st?.busy} onClick={run}>{st?.busy ? 'Compiling' : 'Compile it again now'}</button>
      {st && !st.busy ? (st.error ? <p className="ed-check ed-check-bad">{st.error}</p> : <Check ok={st.ok} yes={`Compiled again just now on the pinned compiler: the same ${st.bytes} byte script.`} no="Compiled again just now and the script is different. Do not trust this event." />) : null}
    </div>
  );
}

function useRootChecks(project) {
  const [st, setSt] = useState({});
  useEffect(() => {
    let alive = true;
    for (const r0 of project?.record?.roots || []) {
      const r = { ...r0, index: Number(r0.index || 0), stateHex: r0.state_hex || '' };
      const key = `${r.txid}:${r.index}`;
      readTx(r.txid).then((tx) => {
        const out = tx.outputs[r.index];
        const ok = !!out && out.script === expectedLock(project, r);
        if (alive) setSt((s) => ({ ...s, [key]: { ok, amount: out?.amount || '0', cid: out?.covenant_id || '' } }));
      }).catch(() => { if (alive) setSt((s) => ({ ...s, [key]: { ok: null } })); });
    }
    return () => { alive = false; };
  }, [project]);
  return st;
}

/** One constructor value: hex as a chain id (all zero shown as such), anything else as text. */
function CtorValue({ a, owner }) {
  return (
    <>
      {a.hex ? (zero(a.text) ? <span className="ed-dim">all zero ({a.text.length / 2} bytes)</span> : <ChainId value={a.text} label={a.name || 'Value'} />) : <span className="ed-mono">{a.text}</span>}
      {a.hex && a.text === owner ? <span className="ed-dim"> the creator's key</span> : null}
    </>
  );
}

/** A list or struct constructor value, item by item. */
function CtorItems({ a, owner }) {
  return (
    <div className="ed-kv ed-kv-tight" data-ctor-items={a.items.length}>
      {a.items.map((x, i) => (
        <div key={`${x.name || i}`} className="ed-kv-row"><span className="ed-dim">{x.name || i}</span><span>{x.items ? <CtorItems a={x} owner={owner} /> : <CtorValue a={{ ...x, name: `${a.name} ${x.name || i}` }} owner={owner} />}</span></div>
      ))}
    </div>
  );
}

function CodeGroup({ project, d, focus, pick, setPick }) {
  const checks = useMemo(() => scriptChecks(project), [project]);
  const roots = useRootChecks(project);
  return (
    <div className="ed-group">
      <p className="ed-lede">{d.contracts.length === 1 ? 'One contract' : `${d.contracts.length} contracts`}. Each source below was compiled on the pinned SilverScript compiler at deploy, and Kaspa only accepts spends that follow the compiled script.</p>
      <Picker d={d} pick={pick} setPick={setPick} />
      {d.contracts.filter((c) => d.contracts.length < 2 || c.name === pick).map((c) => {
        const ck = checks[c.name] || {};
        const rec = (project.record.contracts || []).find((x) => x.name === c.name);
        const myRoots = d.roots.filter((r) => r.contract === c.name);
        return (
          <article key={c.name} className="ed-card" id={`ed-c-${c.name}`}>
            <header className="ed-card-head">
              <h4 className="ed-h4">{c.name}</h4>
              {c.roles.length ? <span className="ed-dim">{c.roles.join(', ')}</span> : null}
            </header>
            <Rows rows={[
              ['Script size', `${c.scriptBytes.toLocaleString('en-US')} bytes${c.stateBytes ? `, of which ${c.stateBytes} bytes are state` : ''}`],
              ['Script hash', <ChainId key="h" value={c.scriptHash} kind="script" label="Script hash" />],
              ...(c.companionOf ? [
                ['Made by', <span key="m" className="ed-mono">{c.companionOf}</span>],
                ...(c.codeHash ? [['Code hash', <ChainId key="t" value={c.codeHash} label="Code hash" />]] : []),
              ] : [['Address', <ChainId key="a" value={c.address} kind="address" label="Address" />]]),
              ['Source sha256', <ChainId key="s" value={c.sourceSha256} label="Source sha256" />],
              ['Compiler sha256', <ChainId key="p" value={c.compilerSha256} label="Compiler sha256" />],
            ]} />
            {c.companionOf ? <p className="ed-dim">A companion contract. Its coins are made by {c.companionOf} and carry or name its covenant id, each with its own state, so Covex shows its code here but never lists or follows those coins on their own.</p> : null}
            <Check ok={ck.hashOk === null ? null : !!(ck.hashOk && ck.addressOk)} yes="Checked in your browser: the compiled script hashes to this script hash and this address." no="The compiled script does not hash to this script hash or address." wait="The compiled script is not stored, so it cannot be checked here." />
            {myRoots.map((r) => {
              const s = roots[`${r.txid}:${r.index}`];
              return <Check key={r.txid + r.index} ok={s ? s.ok : null} yes={`The root coin on Kaspa (transaction ${r.txid.slice(0, 10)}, output ${r.index}) is locked by exactly this script${r.stateHex ? ' with its starting state' : ''}.`} no={`The root coin on Kaspa (transaction ${r.txid.slice(0, 10)}) is not locked by this script.`} wait={s ? 'The public Kaspa index did not answer, so the root coin could not be read.' : 'Reading the root coin on Kaspa.'} />;
            })}
            <CompiledCode hex={c.scriptHex} name={c.name} compiler={c.compilerSha256 || undefined} hash={c.scriptHash} hashLabel="Script hash" entryNames={c.entries.map((e) => e.name)} />
            <Recompile c={c} rec={rec} expect={c.scriptHash ? `aa20${c.scriptHash}87` : ''} />
            {c.ctor.length ? (
              <details className="ed-sub">
                <summary>Constructor values ({c.ctor.length})</summary>
                <dl className="ed-kv ed-kv-tight">
                  {c.ctor.map((a) => (
                    <div key={a.name} className="ed-kv-row">
                      <dt className="ed-mono">{a.name} <span className="ed-dim">{a.type}</span></dt>
                      <dd>{a.items ? <CtorItems a={a} owner={project.owner_xonly} /> : <CtorValue a={a} owner={project.owner_xonly} />}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            ) : null}
            {c.stateFields.length ? (
              <details className="ed-sub">
                <summary>State it keeps ({c.stateFields.length} fields)</summary>
                <p className="ed-mono ed-wrap">{c.stateFields.map((f) => `${f.type} ${f.name}`).join(', ')}</p>
              </details>
            ) : null}
            <SourceView c={c} focus={focus?.c === c.name ? focus.line : 0} />
          </article>
        );
      })}
    </div>
  );
}

function RulesGroup({ d, onLine, runSteps, pick, setPick }) {
  return (
    <div className="ed-group">
      {d.contracts.filter((c) => c.resolution).map((c) => (
        <article key={`res-${c.name}`} className="ed-card" data-ed-resolution={c.name}>
          <header className="ed-card-head"><h4 className="ed-h4">How the result is settled</h4><span className="ed-dim">{c.name}</span></header>
          {c.resolution.matches
            ? <p className="ed-dim">Read from this contract's code and its deployed values. The covenant enforces every line below on chain.</p>
            : <p className="ed-check ed-check-bad">This contract changes the result rules Build writes, so the lines below may not match what it does. Read its code before you rely on them.</p>}
          <dl className="ed-kv">
            {c.resolution.rows.map((r) => (
              <div key={r.label} className="ed-kv-row">
                <dt>{r.label}</dt>
                <dd>
                  <p className="ed-wrap">{r.text}</p>
                  {(r.keys || []).length ? (
                    <div className="ed-res-keys">
                      {r.keys.map((k) => <div key={k.name} className="ed-res-key">{k.value ? <ChainId value={k.value} kind="pubkey" label={k.name} /> : <span className="ed-dim ed-mono">{k.name}</span>}</div>)}
                    </div>
                  ) : null}
                </dd>
              </div>
            ))}
          </dl>
        </article>
      ))}
      <Picker d={d} pick={pick} setPick={setPick} />
      {d.contracts.filter((c) => d.contracts.length < 2 || c.name === pick).map((c) => (
        <article key={c.name} className="ed-card">
          <header className="ed-card-head"><h4 className="ed-h4">{c.name}</h4><span className="ed-dim">{c.entries.length} {c.entries.length === 1 ? 'way' : 'ways'} to spend</span></header>
          {c.summary.length ? <p data-covex-summary="1">{c.summary.join(' ')}</p> : null}
          {c.creatorNote ? <p className="ed-dim" data-creator-note="1">Creator note in the source, not checked by Covex: {c.creatorNote}</p> : null}
          <div className="ed-entries">
            {c.entries.map((e) => (
              <section key={e.name} className="ed-entry">
                <div className="ed-entry-head">
                  <span className="ed-mono ed-entry-name">{e.name}({e.params.join(', ')})</span>
                  <span className={`ed-tag ${e.gate === 'open' ? 'ed-tag-open' : 'ed-tag-key'}`}>{e.label}</span>
                  {e.ends ? <span className="ed-tag">Closes the coin</span> : null}
                </div>
                <p>{e.who}</p>
                <p><strong>When:</strong> {e.when.length ? `${e.when.join('; ')}.` : 'no phase or time condition of its own.'}</p>
                {e.effect.length ? <p><strong>Result:</strong> {e.effect.join('; ')}.</p> : null}
                {e.notes ? <p className="ed-dim">Creator note in the source: {e.notes}</p> : null}
                <p className="ed-dim">
                  {e.checks ? `${e.checks} checks in the source. ` : ''}{e.script ? `${e.script} ` : ''}Entry tag <span className="ed-mono">{e.tag}</span>.
                  {e.line ? <> <button type="button" className="ed-link" onClick={() => onLine(c.name, e.line)}>Read it at line {e.line}</button></> : null}
                </p>
              </section>
            ))}
          </div>
        </article>
      ))}
      {d.steps.length ? (
        <article className="ed-card">
          <header className="ed-card-head"><h4 className="ed-h4">Steps anyone can run</h4><span className="ed-dim">{d.steps.length} declared by the creator</span></header>
          <p className="ed-dim">These spends need no signature. Any browser can send one when its conditions hold, and the contract still checks every rule.</p>
          {d.steps.map((s, i) => (
            <section key={`${s.label}${i}`} className="ed-entry">
              <div className="ed-entry-head"><span className="ed-entry-name">{s.label}</span><span className="ed-dim ed-mono">{s.contract}.{s.entry}</span></div>
              <p><strong>When:</strong> {s.when.join('; ')}.</p>
              {s.lockTime ? <p><strong>Not before:</strong> {s.lockTime}.</p> : null}
              <div className="ed-pays">
                {s.pays.map((p, k) => (
                  <p key={k}><strong>Output {k + 1}:</strong> <span className="ed-mono">{p.value}</span> to {p.to}{p.keeps.length ? `, where ${p.keeps.join(', ')}` : ''}.</p>
                ))}
              </div>
              {s.fee ? <p className="ed-dim">{s.fee}.</p> : null}
            </section>
          ))}
          {runSteps}
        </article>
      ) : null}
      {d.attesters.length ? (
        <article className="ed-card">
          <header className="ed-card-head"><h4 className="ed-h4">Signed data this event trusts</h4></header>
          <p className="ed-dim">The contracts accept data signed by these keys, as the creator declared them. Check who holds each key before you rely on it.</p>
          {d.attesters.map((a) => (
            <section key={a.label} className="ed-entry">
              <div className="ed-entry-head"><span className="ed-entry-name">{a.label}</span></div>
              <ChainId value={a.pubkey} kind="pubkey" label="Signer key" />
              <p>BIP340 signature over the {a.hash} hash of each message{a.prefix ? `, messages starting ${a.prefix}` : ''}{a.proof ? ', items may also prove themselves through a signed batch root' : ''}.</p>
              {a.source ? <p className="ed-wrap ed-dim">Data read from {a.source}{a.items ? `, items at ${a.items}` : ''}{a.message ? `, message in ${a.message}` : ''}{a.signature ? `, signature in ${a.signature}` : ''}.</p> : <p className="ed-dim">No data address declared; the event UI brings its own signed data.</p>}
              {a.format ? <p className="ed-dim">{a.format}</p> : null}
            </section>
          ))}
        </article>
      ) : null}
      {d.feeVault ? (
        <article className="ed-card">
          <header className="ed-card-head"><h4 className="ed-h4">Creator fee vault</h4><span className="ed-dim">{d.feeVault.contract}</span></header>
          <p className="ed-dim">{d.feeVault.plain ? 'A plain script vault with no covenant id. Fees are paid to the address below, and its contract, listed above, decides who may take them.' : "The creator's own contract decides who may take these coins. Its rules are listed above."}</p>
          <ChainId value={d.feeVault.address} kind="address" label="Address" />
          {d.feeVault.covenantId ? <ChainId value={d.feeVault.covenantId} label="Covenant id" /> : null}
        </article>
      ) : null}
    </div>
  );
}

function useAddressCoins(project) {
  const [st, setSt] = useState({});
  useEffect(() => {
    let alive = true;
    const companions = new Set((project?.record?.contracts || []).filter((x) => x?.companion_of).map((x) => x.name));
    for (const [name, comp] of Object.entries(project?.compiled || {})) {
      if (companions.has(name)) continue;
      const c = { name, address: comp?.address || '' };
      if (!c.address) continue;
      readJson(`/address/${encodeURIComponent(c.address)}/utxos`).then((rows) => {
        const list = (Array.isArray(rows) ? rows : []).map((u) => ({ txid: u?.outpoint?.transactionId || '', index: u?.outpoint?.index ?? 0, amount: String(u?.utxoEntry?.amount ?? '0') }));
        if (alive) setSt((s) => ({ ...s, [c.name]: list }));
      }).catch(() => { if (alive) setSt((s) => ({ ...s, [c.name]: null })); });
    }
    return () => { alive = false; };
  }, [project]);
  return st;
}

/** Sompi at the contracts' own addresses that is not already one of the followed coins. */
export function addressOnlySompi(at, coins) {
  const followed = new Set((coins || []).map((c) => `${String(c.txid || '').toLowerCase()}:${Number(c.index ?? 0)}`));
  let n = 0n;
  for (const u of Object.values(at || {}).filter(Array.isArray).flat()) {
    if (followed.has(`${String(u.txid || '').toLowerCase()}:${Number(u.index ?? 0)}`)) continue;
    try { n += BigInt(u.amount); } catch { /* skip */ }
  }
  return n;
}

// Adds the event's unspent child coins to the Locked figure and the coin count.
export function withChildren(d, children) {
  const rows = (children && children.rows) || [];
  let extra = 0n;
  try { extra = BigInt(children?.sompi || 0); } catch { extra = 0n; }
  if (!rows.length || extra <= 0n) return d;
  return { ...d, lockedSompi: (BigInt(d.lockedSompi || '0') + extra).toString(), coins: [...d.coins, ...rows.map((r) => ({ ...r, contract: 'Entry or ticket coin', state: [] }))] };
}

function CoinsGroup({ project, d, tip, deviceKeys }) {
  const at = useAddressCoins(project);
  const fixed = addressOnlySompi(at, d.coins);
  return (
    <div className="ed-group">
      <p className="ed-lede">{kasText(BigInt(d.lockedSompi) + fixed)} sits in this event's contracts right now{d.coins.length ? `, in ${d.coins.length} followed ${d.coins.length === 1 ? 'coin' : 'coins'}` : ''}.{tip?.daa ? ` Read at ${daaText(tip.daa, tip)}.` : ''}</p>
      <article className="ed-card">
        <header className="ed-card-head"><h4 className="ed-h4">Root coins</h4></header>
        <p className="ed-dim">The coins the creator funded at deploy. Every later coin of the event descends from one of them.</p>
        {d.roots.map((r) => (
          <section key={`${r.txid}:${r.index}`} className="ed-entry">
            <div className="ed-entry-head"><span className="ed-entry-name">{r.contract}</span></div>
            {r.covenantId ? <ChainId value={r.covenantId} label="Covenant id" /> : <p className="ed-dim">A plain script coin with no covenant id.</p>}
            <ChainId value={r.txid} kind="txid" label="Funding transaction" />
          </section>
        ))}
      </article>
      {d.coins.length ? (
        <article className="ed-card">
          <header className="ed-card-head"><h4 className="ed-h4">Coins followed now</h4><span className="ed-dim">{kasText(d.lockedSompi)}</span></header>
          {d.coins.map((c) => (
            <section key={`${c.txid}:${c.index}`} className="ed-entry">
              <div className="ed-entry-head"><span className="ed-entry-name">{c.contract}</span><span className="ed-mono">{kasText(c.value)}</span></div>
              {c.covenantId ? <ChainId value={c.covenantId} label="Covenant id" /> : null}
              {c.address ? <ChainId value={c.address} kind="address" label="Address" /> : null}
              {c.state.length ? (
                <dl className="ed-kv ed-kv-tight">
                  {c.state.map((s) => <div key={s.name} className="ed-kv-row"><dt className="ed-mono">{s.name}</dt><dd>{s.hex !== undefined ? (zero(s.hex) ? <span className="ed-dim">empty</span> : <ChainId value={s.hex} label={s.name} />) : s.text}</dd></div>)}
                </dl>
              ) : null}
            </section>
          ))}
        </article>
      ) : null}
      <article className="ed-card">
        <header className="ed-card-head"><h4 className="ed-h4">Coins at each contract's own address</h4></header>
        <p className="ed-dim">A contract that keeps no state has one address, so every coin it holds sits there.</p>
        {d.contracts.filter((c) => !c.companionOf).map((c) => {
          const list = at[c.name];
          return (
            <section key={c.name} className="ed-entry">
              <div className="ed-entry-head"><span className="ed-entry-name">{c.name}</span><span className="ed-mono">{list === undefined ? 'Reading' : list === null ? 'Not answering' : `${list.length} ${list.length === 1 ? 'coin' : 'coins'}, ${kasText(list.reduce((n, u) => n + BigInt(u.amount), 0n))}`}</span></div>
              <ChainId value={c.address} kind="address" label="Address" />
            </section>
          );
        })}
      </article>
      {deviceKeys}
    </div>
  );
}

function HistoryGroup({ d }) {
  return (
    <div className="ed-group">
      <Rows rows={[
        ['Creator', <ChainId key="c" value={d.creator.address} kind="address" label="Creator address" />],
        ['Event id', <ChainId key="i" value={d.id} label="Event id" />],
        ['First deploy', utcText(d.createdAt)],
        ['Latest deploy', `${utcText(d.updatedAt)}, revision ${d.revision ?? 1}`],
        ['Signed record', <ChainId key="g" value={d.digest} label="Record digest" />],
        ['UI review', d.ui.review === 'passed' ? `Passed, version ${d.ui.version}` : d.ui.review === 'flagged' ? `Flagged${d.ui.flags.length ? `: ${d.ui.flags.join('; ')}` : ''}` : d.ui.review === 'pending' ? 'Waiting for the UI files' : 'No UI'],
        ['On Explore', d.listed ? 'Listed, placed by tier and coins locked like every event' : 'Not listed now'],
      ]} />
      <p className="ed-dim">The creator signed the full record above (every source, constructor value, root coin and step) with the creator's wallet key. Each deploy below is one such signature.</p>
      {d.revisions.length ? (
        <ol className="ed-hist">
          {d.revisions.slice().reverse().map((h, i) => (
            <li key={i} className="ed-hist-row">
              <span className="ed-hist-when">{utcText(h.at)}</span>
              <span>{h.kind === 'deploy' ? `Revision ${h.rev} deployed` : h.kind === 'ui' ? `UI version ${h.version} uploaded, review ${h.review}${h.flags.length ? ` (${h.flags.join('; ')})` : ''}` : h.kind}</span>
              {h.digest ? <ChainId value={h.digest} label="Digest" /> : null}
            </li>
          ))}
        </ol>
      ) : <p className="ed-dim">The deploy log is not answering right now.</p>}
      {d.ui.files.length ? (
        <details className="ed-sub">
          <summary>UI files ({d.ui.files.length})</summary>
          <dl className="ed-kv ed-kv-tight">
            {d.ui.files.map((f) => <div key={f.name} className="ed-kv-row"><dt className="ed-mono">{f.name} <span className="ed-dim">{f.size.toLocaleString('en-US')} bytes</span></dt><dd><ChainId value={f.sha256} label={`${f.name} sha256`} /></dd></div>)}
          </dl>
        </details>
      ) : null}
    </div>
  );
}

/** The event itself: what the creator wrote (only when they wrote it) and the facts on chain. */
export function EventFacts({ d }) {
  const status = d.listed ? 'Listed on Explore' : 'Not listed on Explore';
  return (
    <div className="ed-facts" data-event-facts="1">
      {d.summary ? (
        <div className="ed-card">
          <header className="ed-card-head"><h4 className="ed-h4">From the creator</h4></header>
          <p className="cxd-creator">{d.summary}</p>
        </div>
      ) : null}
      <Rows rows={[
        d.name ? ['Event', d.name] : null,
        ['Event id', <ChainId key="i" value={d.id} label="Event id" />],
        d.creator.address ? ['Creator', <ChainId key="c" value={d.creator.address} kind="address" label="Creator address" />] : null,
        ['Locked', `${kasText(d.lockedSompi)} in ${d.coins.length} ${d.coins.length === 1 ? 'coin' : 'coins'}`],
        ['Status', status],
        d.feeVault?.address ? ['Creator fee vault', <ChainId key="v" value={d.feeVault.address} kind="address" label="Fee vault" />] : null,
      ]} />
    </div>
  );
}

/**
 * The Details section. Collapsed until opened; `openSignal` (a number) opens it and scrolls to it.
 * `runSteps` and `deviceKeys` are the page's interactive parts, shown inside the matching group.
 */
export default function EventDetails({ project, openSignal = 0, runSteps = null, deviceKeys = null, defaultOpen = false, embedded = false }) {
  const [openState, setOpen] = useState(!!defaultOpen);
  const open = embedded || openState;
  const [group, setGroup] = useState('code');
  // The event's own page can open Details on one part (Covex.page.details(part) in the site kit).
  useEffect(() => {
    const on = (e) => { if (['code', 'rules', 'coins', 'history'].includes(e?.detail)) setGroup(e.detail); };
    window.addEventListener('covex:details-part', on);
    return () => window.removeEventListener('covex:details-part', on);
  }, []);
  const [focus, setFocus] = useState(null);
  const [instances, setInstances] = useState([]);
  // child coins (ticket stubs, entry deposits) count in the Locked figure, as on the Explore card.
  const [children, setChildren] = useState({ sompi: 0n, rows: [] });
  const [history, setHistory] = useState([]);
  const [tip, setTip] = useState(null);
  useEffect(() => {
    if (!openSignal) return;
    setOpen(true);
    window.setTimeout(() => document.getElementById('event-details')?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 30);
  }, [openSignal]);
  useEffect(() => {
    if (!open || !project?.id) return undefined;
    let alive = true;
    getInstancesFull(project.id).then((r) => { if (alive) { setInstances(r.instances); setChildren({ sompi: childSompi(r), rows: childRows(r) }); } }).catch(() => {});
    getHistory(project.id).then((h) => { if (alive) setHistory(h); }).catch(() => {});
    readJson('/status').then((s) => { if (alive) setTip({ daa: String(s?.node_sync?.mainnet?.tip_daa ?? '0'), at: Date.now() }); }).catch(() => {});
    return () => { alive = false; };
  }, [open, project?.id]);
  const d0 = useMemo(() => buildEventDetails(project, { instances, tip, history }), [project, instances, tip, history]);
  const d = useMemo(() => withChildren(d0, children), [d0, children]);
  const [pickState, setPick] = useState('');
  const pick = d.contracts.some((c) => c.name === pickState) ? pickState : (d.contracts[0]?.name || '');
  const onLine = (c, line) => { setGroup('code'); setPick(c); setFocus({ c, line }); };
  return (
    <section className="ed" id="event-details" data-covex-details="event" aria-labelledby="event-details-title">
      <div className="ed-head">
        <div className="ed-head-text">
          <h2 id="event-details-title" className="ed-h2">Details</h2>
          <p className="ed-head-sub">The covenant code, its rules, its coins and its history, read from the deployed source and from Kaspa. The creator cannot edit or hide this section.</p>
        </div>
        <button type="button" className="ed-btn ed-head-act" aria-expanded={open} aria-controls="event-details-body" onClick={() => setOpen((v) => !v)}>{open ? 'Hide details' : 'Show details'}</button>
      </div>
      {open ? (
        <div id="event-details-body" className="ed-body">
          <EventFacts d={d} />
          <div className="ed-tabs" role="tablist" aria-label="Details">
            {GROUPS.map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={group === id} className={`ed-tab${group === id ? ' ed-tab-on' : ''}`} onClick={() => setGroup(id)}>{label}</button>
            ))}
          </div>
          <div role="tabpanel" aria-label={GROUPS.find(([id]) => id === group)[1]}>
            {group === 'code' ? <CodeGroup project={project} d={d} focus={focus} pick={pick} setPick={setPick} /> : null}
            {group === 'rules' ? <RulesGroup d={d} onLine={onLine} runSteps={runSteps} pick={pick} setPick={setPick} /> : null}
            {group === 'coins' ? <CoinsGroup project={project} d={d} tip={tip} deviceKeys={deviceKeys} /> : null}
            {group === 'history' ? <HistoryGroup d={d} /> : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
