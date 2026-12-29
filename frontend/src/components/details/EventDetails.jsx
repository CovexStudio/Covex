import { explorerTxUrl, explorerAddressUrl } from '../../lib/explorer.js';
import { readEventHoldings, addressOutputs, rootLockMatch } from '../../lib/platform/eventCoins.js';
import { addressTargets, ownAddressCoins, extraAddressSompi, extraAddressCount } from '../../lib/platform/eventAddressCoins.js';
import { listProjects } from '../../lib/platform/api.js';
import { eventListNote } from '../../lib/platform/creatorEvents.js';
import { inRequestWindow } from '../../lib/approvalWindow.js';
import { readChainTip } from '../../lib/composer/nowDaa.js';
import { useObservedRead } from '../useObservedRead.js';
// EventDetails.jsx. The Details section on the page of every event
// deployed from Studio. It sits on the Covex page outside the creator's frame, so the creator's code
// cannot change or hide it, and it renders only from the stored deploy (every contract's source, the
// pinned compiler's output, the deploy log) and from the chain. Nothing here knows any event or kind.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChainId } from '../ChainId.jsx';
import { apiUrl } from '../../lib/apiBase.js';
import { getInstancesFull, getHistory, readIndexedTx } from '../../lib/platform/api.js';
import { childSompi, childRows } from '../../lib/platform/childCoins.js';
import { buildEventDetails, scriptChecks, expectedLock, tokenizeLine, utcText } from '../../lib/platform/eventDetails.js';
import { kasText, daaText } from '../../lib/platform/kindView.js';
import { sha256Hex } from '../../lib/platform/codec.js';
import CompiledCode from './CompiledCode.jsx';
import { stripComments } from '../../lib/platform/stripComments.js';
import { feeRows, timingRows, settlementRows } from '../../lib/platform/detailsCategories.js';
import { plainAmount, plainPayee, fieldLabels, labelWords, tankSelector } from '../../lib/platform/plainAmount.js';

function entryWhenWords(w, c) {
  const lab = fieldLabels(String(c?.recordSource ?? c?.source ?? ''));
  let t = String(w ?? '');
  t = t.replace(/only once the network clock reaches nt \+ c \+ 1/, 'only once the side to move has run out of time');
  t = t.replace(/only once the network clock reaches OpTxInputDaaScore\(0\) \+ window/, 'only once the time limit for a move has passed since the last move');
  t = t.replace(/only once the network clock reaches OpTxInputDaaScore\(0\) \+ jwin/, 'only once the join window has passed since the game was opened');
  return labelWords(t, lab);
}

function plainPayLine(p, contract, d) {
  const c = (d?.contracts || []).find((x) => x.name === contract);
  const lab = fieldLabels(String(c?.recordSource ?? c?.source ?? ''));
  const amount = tankSelector(p.raw, lab) || labelWords(plainAmount(p.raw || p.value) || p.value, lab);
  return `${amount} goes to ${labelWords(plainPayee(p.to), lab)}`;
}
import './eventDetails.css';
import PublishedSource from './PublishedSource.jsx';
import { participationTerms } from './participationTerms.js';

// Owner rule: visitors never read the word template. Kaspa's builtin names contain it, so the code view
// shows it as code (the legacy Details panel does the same). the code view, Copy
// and Download never include comments; the hash check runs on the exact stored file.
const noTpl = (t) => String(t).replace(/TEMPLATE/g, 'CODE').replace(/Template/g, 'Code').replace(/template/g, 'code');
const zero = (h) => /^0*$/.test(String(h || ''));

async function readJson(path, signal) {
  const r = await fetch(apiUrl(path), { signal, headers: { accept: 'application/json' }, cache: 'no-store' });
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

// never show a comment. The model already strips them; this strips again so no
// caller can bring one back. Copy and Download give the same comment-free code.
function SourceView({ c, focus, open }) {
  const [copied, setCopied] = useState(false);
  const selectedLine = useRef(null);
  const shown = useMemo(() => stripComments(c.source), [c.source]);
  const sha = useMemo(() => sha256Hex(new TextEncoder().encode(c.recordSource ?? c.source)), [c.recordSource, c.source]);
  useLayoutEffect(() => {
    // The sheet lives in a shadow root. Target the actual line, including on repeated jumps.
    const el = selectedLine.current;
    if (!focus || !el) return;
    const box = el.closest('details');
    if (box) box.open = true;
    el.focus({ preventScroll: true });
    // Keep focus and the visible line together on the first frame.
    el.scrollIntoView({ block: 'center', inline: 'start', behavior: 'instant' });
  }, [focus]);
  const lines = shown.replace(/\n$/, '').split('\n');
  const copy = () => navigator.clipboard?.writeText(shown).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1400); }).catch(() => {});
  return (
    <details className="ed-sub ed-srcbox" open={open || undefined} data-source-box={c.name}>
      <summary><span className="ed-mono">{c.file}</span> <span className="ed-dim">{lines.length} lines, {c.sourceBytes.toLocaleString('en-US')} bytes of code</span></summary>
      <div className="ed-src">
        <div className="ed-src-bar">
          <span className="ed-mono ed-src-file">{c.file}</span>
          <span className="ed-dim">Comments are left out here. The hash check uses the recorded file.</span>
          <span className="ed-src-acts">
            <button type="button" className="ed-btn" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
            <button type="button" className="ed-btn" onClick={() => download(c.file, shown)}>Download</button>
          </span>
        </div>
        {sha ? <Check ok={!c.sourceSha256 ? null : sha === c.sourceSha256} yes="The recorded file has the sha256 from the deploy." no="The recorded file does not have the sha256 from the deploy." wait="No source hash was recorded for this contract." /> : null}
        <pre className="ed-code" tabIndex={0} aria-label={c.file + ' source code'}>
          {lines.map((l, i) => (
            <span key={i} id={'ed-l-' + c.name + '-' + (i + 1)}
              ref={focus?.line === i + 1 ? selectedLine : null} tabIndex={focus?.line === i + 1 ? -1 : undefined}
              className={'ed-line' + (focus?.line === i + 1 ? ' ed-line-on' : '')}>
              <span className="ed-ln" aria-hidden="true">{i + 1}</span>
              {tokenizeLine(noTpl(l)).map((t, k) => (t.c ? <span key={k} className={'ed-hl-' + t.c}>{t.t}</span> : t.t))}
              {'\n'}
            </span>
          ))}
        </pre>
      </div>
    </details>
  );
}

function Recompile({ c, rec, expect }) {
  const [st, setSt] = useState(null);
  const run = async () => {
    setSt({ busy: true });
    try {
      const args = rec?.ctor_args && rec.ctor_args.length ? rec.ctor_args : null;
      const j = await inRequestWindow(async signal => {
        const r = await fetch(apiUrl('/compile'), { signal, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: c.recordSource ?? c.source, constructor_args: args, language: 'silverscript' }) });
        if (!r.ok) throw new Error('Compilation unavailable. Try again later.');
        const result = await r.json();
        if (!result.success || !result.p2sh_script_hex || !expect) throw new Error('No compiled lock available for comparison.');
        return result;
      }, 30000, 'Compilation timed out. Try again.');

      const got = String(j.p2sh_script_hex || '').toLowerCase();
      setSt({ ok: got === expect, compiler: j.compiler_sha256 || '', bytes: j.bytecode_len });
    } catch (e) { setSt({ error: String(e.message || e) }); }
  };
  return (
    <div className="ed-recompile">
      <button type="button" className="ed-btn" disabled={st?.busy} onClick={run}>{st?.busy ? 'Compiling' : 'Compile it again now'}</button>
      {st && !st.busy ? (st.error ? <p className="ed-check ed-check-bad">{st.error}</p> : <Check ok={st.ok} yes={`The compiled lock matches the published script hash.`} no="Compiled again just now and the script is different. Do not trust this event." />) : null}
    </div>
  );
}

function useRootChecks(project) {
  const read = useCallback(async signal => {
    const transactions = new Map();
    const pairs = await Promise.all((project.record?.roots || []).map(async root => {
      const key = root.contract + ':' + root.txid + ':' + root.index;
      try {
        if (!transactions.has(root.txid)) transactions.set(root.txid, readIndexedTx(root.txid, { signal }));
        const tx = await transactions.get(root.txid);
        return [key, { ok: rootLockMatch(tx, root, expectedLock(project, root)) }];
      } catch { return [key, { ok: null }]; }
    }));
    return Object.fromEntries(pairs);
  }, [project]);
  const result = useObservedRead(read, Boolean(project), 120000, 15000);
  if (result?.status === 'unavailable') return Object.fromEntries((project?.record?.roots || []).map(r => [r.txid + ':' + r.index, {ok:null}]));
  return result?.value || {};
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
        <div key={`${x.name || i}`} className="ed-kv-row"><span className="ed-dim">{x.name ? noTpl(x.name) : i}</span><span>{x.items ? <CtorItems a={x} owner={owner} /> : <CtorValue a={{ ...x, name: `${a.name} ${x.name || i}` }} owner={owner} />}</span></div>
      ))}
    </div>
  );
}

function CodeGroup({ project, d, pick, setPick, hidePicker = false, compiledCollapsed = false }) {
  const checks = useMemo(() => scriptChecks(project), [project]);
  const roots = useRootChecks(project);
  return (
    <div className="ed-group">
      <p className="ed-lede">{d.contracts.length === 1 ? 'One contract' : `${d.contracts.length} contracts`}. Each source below was compiled on the pinned SilverScript compiler at deploy, and Kaspa only accepts spends that follow the compiled script.</p>
      {hidePicker ? null : <Picker d={d} pick={pick} setPick={setPick} />}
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
              const s = roots[`${r.contract}:${r.txid}:${r.index}`];
              return <Check key={r.txid + r.index} ok={s ? s.ok : null} yes={`The accepted output (transaction ${r.txid.slice(0, 10)}, output ${r.index}) matched this script${r.stateHex ? ' with its starting state' : ''}.`} no={`The funding output (transaction ${r.txid.slice(0, 10)}) differs from the recorded lock or covenant ID.`} wait={s ? 'The public index could not confirm this exact funding output.' : 'Reading the root coin on Kaspa.'} />;
            })}
            <CompiledCode hex={c.scriptHex} name={c.name} compiler={c.compilerSha256 || undefined} hash={c.scriptHash} hashLabel="Script hash" entryNames={c.entries.map((e) => e.name)} collapsed={compiledCollapsed} hashOneLine={compiledCollapsed} />
            <Recompile key={project.id+':'+project.revision+':'+c.name} c={c} rec={rec} expect={c.scriptHash ? `aa20${c.scriptHash}87` : ''} />
            {c.ctor.length ? (
              <details className="ed-sub">
                <summary>Constructor values ({c.ctor.length})</summary>
                <dl className="ed-kv ed-kv-tight">
                  {c.ctor.map((a) => (
                    <div key={a.name} className="ed-kv-row">
                      <dt className="ed-mono">{noTpl(a.name)} <span className="ed-dim">{noTpl(a.type)}</span></dt>
                      <dd>{a.items ? <CtorItems a={a} owner={project.owner_xonly} /> : <CtorValue a={a} owner={project.owner_xonly} />}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            ) : null}
            {c.stateFields.length ? (
              <details className="ed-sub">
                <summary>State it keeps ({c.stateFields.length} fields)</summary>
                <p className="ed-mono ed-wrap">{c.stateFields.map((f) => `${f.type} ${noTpl(f.name)}`).join(', ')}</p>
              </details>
            ) : null}
          </article>
        );
      })}
    </div>
  );
}

function RulesGroup({ d, onLine, pick, setPick }) {
  return (
    <div className="ed-group">
      <Picker d={d} pick={pick} setPick={setPick} />
      {d.contracts.filter((c) => d.contracts.length < 2 || c.name === pick).map((c) => (
        <article key={c.name} className="ed-card">
          <header className="ed-card-head"><h4 className="ed-h4">{c.name}</h4><span className="ed-dim">{c.entries.length} {c.entries.length === 1 ? 'way' : 'ways'} to spend</span></header>
          {c.summary.length ? <p data-covex-summary="1">{c.summary.join(' ')}</p> : null}
          <div className="ed-entries">
            {c.entries.map((e) => (
              <section key={e.name} className="ed-entry">
                <div className="ed-entry-head">
                  <span className="ed-mono ed-entry-name">{e.name}({e.params.join(', ')})</span>
                  <span className={`ed-tag ${e.gate === 'open' ? 'ed-tag-open' : 'ed-tag-key'}`}>{e.label}</span>
                  {e.ends ? <span className="ed-tag">Closes the coin</span> : null}
                </div>
                <p>{e.who}</p>
                <p><strong>When:</strong> {e.when.length ? `${e.when.map((w) => entryWhenWords(w, c)).join('; ')}.` : 'no phase or time condition of its own.'}</p>
                {e.effect.length ? <p><strong>Result:</strong> {e.effect.join('; ')}.</p> : null}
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
                  <p key={k}><strong>Output {k + 1}:</strong> {plainPayLine(p, s.contract, d)}{p.keeps.length ? `, where ${p.keeps.join(', ')}` : ''}.</p>
                ))}
              </div>
              {s.fee ? <p className="ed-dim">{s.fee}.</p> : null}
            </section>
          ))}
        </article>
      ) : null}
    </div>
  );
}
const readListed = (signal) => listProjects({}, { signal }).catch(() => null);
function useAddressCoins(project) {
  const targets = useMemo(() => {
    return addressTargets(project);
  }, [project]);
  const read = useCallback(async signal => {
    const byAddress = new Map();
    return Object.fromEntries(await Promise.all(targets.map(async ([name, address]) => {
      if (!byAddress.has(address)) byAddress.set(address,
        readJson('/address/' + encodeURIComponent(address) + '/utxos', signal).then(addressOutputs).catch(() => null));
      return [name, await byAddress.get(address)];
    })));
  }, [targets]);
  const result = useObservedRead(read, targets.length > 0, 30000);
  return result?.value || Object.fromEntries(targets.map(([name]) => [name, result ? null : undefined]));
}

/** Sompi at the contracts' own addresses that is not already one of the followed coins. */
export function addressOnlySompi(at, coins) {
  const followed = new Set((coins || []).map((c) => `${String(c.txid || '').toLowerCase()}:${Number(c.index ?? 0)}`));
  let n = 0n;
  for (const u of Object.values(at || {}).filter(Array.isArray).flat()) {
    if (followed.has(`${String(u.txid || '').toLowerCase()}:${Number(u.index ?? 0)}`)) continue;
    followed.add(String(u.txid).toLowerCase() + ':' + u.index);
    try { n += BigInt(u.amount); } catch { /* skip */ }
  }
  return n;
}

/** How many coins at the contracts' own addresses are not already followed coins. */
export function addressOnlyCount(at, coins) {
  const followed = new Set((coins || []).map((c) => `${String(c.txid || '').toLowerCase()}:${Number(c.index ?? 0)}`));
  let n = 0;
  for (const u of Object.values(at || {}).filter(Array.isArray).flat()) {
    if (!followed.has(`${String(u.txid || '').toLowerCase()}:${Number(u.index ?? 0)}`)) {
      followed.add(String(u.txid).toLowerCase() + ':' + u.index);
      n += 1;
    }
  }
  return n;
}

const nCoins = (n) => `${n} ${n === 1 ? 'coin' : 'coins'}`;
const ownAddress = (n) => (n === 1 ? "a contract's own address" : "the contracts' own addresses");
/** ", in 2 coins: 1 followed coin and 1 coin at a contract's own address", counted like the total. */
export function coinCountText(followed, atAddress) {
  const total = followed + atAddress;
  if (!total) return '';
  if (!atAddress) return `, in ${nCoins(followed)}`;
  if (!followed) return `, in ${nCoins(atAddress)} at ${ownAddress(atAddress)}`;
  return `, in ${nCoins(total)}: ${followed} followed ${followed === 1 ? 'coin' : 'coins'} and ${nCoins(atAddress)} at ${ownAddress(atAddress)}`;
}

// Adds the event's unspent child coins to the Locked figure and the coin count.
export function withChildren(d, children) {
  const rows = (children && children.rows) || [];
  let extra;
  try { extra = BigInt(children?.sompi || 0); } catch { extra = 0n; }
  if (!rows.length || extra <= 0n) return d;
  return { ...d, lockedSompi: (BigInt(d.lockedSompi || '0') + extra).toString(), coins: [...d.coins, ...rows.map((r) => ({ ...r, contract: 'Entry or ticket coin', state: [] }))] };
}

function CoinsGroup({ d, tip, deviceKeys, at, fixed }) {
  return (
    <>
      {fixed === null ? <p className="ed-lede">The full balance is unavailable. Check the funding outputs below.</p> : <p className="ed-lede">{kasText(BigInt(d.lockedSompi) + fixed)} sits in this event's contracts right now{coinCountText(d.coins.length, extraAddressCount(at, d.coins))}.{tip?.daa ? ` Read at ${daaText(tip.daa, tip)}.` : ''}</p>}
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
          <header className="ed-card-head"><h4 className="ed-h4">Coins followed now</h4><span className="ed-dim">{d.coins.length} {d.coins.length === 1 ? 'coin' : 'coins'}, {kasText(d.lockedSompi)}</span></header>
          {d.coins.map((c) => (
            <section key={`${c.txid}:${c.index}`} className="ed-entry">
              <div className="ed-entry-head"><span className="ed-entry-name">{c.contract}</span><span className="ed-mono">{kasText(c.value)}</span></div>
              {c.covenantId ? <ChainId value={c.covenantId} label="Covenant id" /> : null}
              {c.address ? <ChainId value={c.address} kind="address" label="Address" /> : null}
              {c.state.length ? (
                <dl className="ed-kv ed-kv-tight">
                  {c.state.map((s) => <div key={s.name} className="ed-kv-row"><dt className="ed-mono">{noTpl(s.name)}</dt><dd>{s.hex !== undefined ? (zero(s.hex) ? <span className="ed-dim">empty</span> : <ChainId value={s.hex} label={noTpl(s.name)} />) : s.text}</dd></div>)}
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
          const list = at ? at[c.name] : undefined;
          return (
            <section key={c.name} className="ed-entry">
              <div className="ed-entry-head"><span className="ed-entry-name">{c.name}</span><span className="ed-mono">{list === undefined ? 'Reading' : list === null ? 'Not answering' : `${list.length} ${list.length === 1 ? 'coin' : 'coins'}, ${kasText(list.reduce((n, u) => n + BigInt(u.amount), 0n))}`}</span></div>
              <ChainId value={c.address} kind="address" label="Address" />
            </section>
          );
        })}
      </article>
      {deviceKeys}
    </>
  );
}


function HistoryGroup({ d }) {
  return (
    <div className="ed-group">
      <Rows rows={[
        ['First deploy', utcText(d.createdAt)],
        ['Latest deploy', `${utcText(d.updatedAt)}, revision ${d.revision ?? 1}`],
        ['Signed record', <ChainId key="g" value={d.digest} label="Record digest" />],
        ['UI review', d.ui.review === 'passed' ? `Passed, version ${d.ui.version}` : d.ui.review === 'flagged' ? `Flagged${d.ui.flags.length ? `: ${d.ui.flags.join('; ')}` : ''}` : d.ui.review === 'pending' ? 'Waiting for the UI files' : 'No UI'],
        ['On Explore', d.listed ? 'Listed, placed by tier and coins locked like every event' : 'Not listed now'],
      ]} />
      <p className="ed-dim">Check the creator signature in Source. The record covers the contracts, constructor values, root outputs, steps and interface file hashes.</p>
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




const SECTIONS = [
  ['overview', 'Overview'],
  ['value', 'Value'],
  ['how', 'How it works'],
  ['fees', 'Fees and payouts'],
  ['timing', 'Timing'],
  ['settlement', 'Settlement and protections'],
  ['identity', 'Identity'],
  ['source', 'Source code'],
  ['inspect', 'Inspect'],
];
// Older links and the site kit name the four former tabs; each maps to the section that holds it now.
const PART_TO_SECTION = { code: 'source', rules: 'how', steps: 'how', coins: 'value', history: 'identity' };

function Section({ id, title, children }) {
  return (
    <section className="ed-sec" id={'ed-sec-' + id} data-details-section={id} aria-labelledby={'ed-sec-h-' + id}>
      <header className="ed-sec-head">
        <h3 className="ed-sec-title" id={'ed-sec-h-' + id} tabIndex={-1}>{title}</h3>
      </header>
      <div className="ed-group">{children}</div>
    </section>
  );
}

/** A chain value with its copy button (ChainId) and, where the explorer has a page, an explorer link. */
function IdRow({ value, kind = 'id', label, network }) {
  if (!value) return null;
  const href = kind === 'address' ? explorerAddressUrl(value, network) : kind === 'txid' ? explorerTxUrl(value, network) : '';
  return (
    <span className="ed-idrow">
      <ChainId value={value} kind={kind} label={label} />
      {href ? <a className="ed-link ed-explorer" href={href} target="_blank" rel="noreferrer noopener" aria-label={(label || 'Value') + ' on the Kaspa explorer'}>Explorer</a> : null}
    </span>
  );
}

function CategoryRows({ rows, network }) {
  return (
    <dl className="ed-kv">
      {rows.map((r, i) => (
        <div key={r.label + i} className="ed-kv-row">
          <dt>{r.label}</dt>
          <dd>
            {r.kind === 'address' || r.kind === 'pubkey' || r.kind === 'hash' ? <IdRow network={network} value={r.value} kind={r.kind === 'address' ? 'address' : r.kind === 'pubkey' ? 'pubkey' : 'id'} label={r.label} /> : <p className="ed-wrap">{r.value}</p>}
            {r.note ? <p className="ed-dim ed-wrap">{r.note}</p> : null}
            {(r.keys || []).length ? (
              <div className="ed-res-keys">
                {r.keys.map((k) => <div key={k.name} className="ed-res-key">{k.value ? <ChainId value={k.value} kind="pubkey" label={k.name} /> : <span className="ed-dim ed-mono">{k.name}</span>}</div>)}
              </div>
            ) : null}
            {r.warn ? <p className="ed-check ed-check-bad">This contract changes the result rules Build writes, so this line may not match what it does. Read its code before you rely on it.</p> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Two plain sentences at most, from the creator's own description or from the code summary. */
function overviewText(d) {
  const src = String(d.summary || '').trim() || (d.contracts || []).map((c) => (c.summary || []).join(' ')).join(' ');
  const clean = src.replace(/[\u2013\u2014]/g, ', ').replace(/\s+/g, ' ').trim();
  const parts = clean.split(/(?<=[.!?])\s+(?=[A-Z0-9])/);
  return parts.slice(0, 2).join(' ');
}

/**
 * The Details section. Collapsed until opened; opened embedded it shows every section at once.
 * clean categories in a fixed order, the same on every event, no code comments.
 * runSteps and deviceKeys are the page's interactive parts, shown inside the matching section.
 */
export default function EventDetails({ project, openSignal = 0, runSteps = null, deviceKeys = null, defaultOpen = false, embedded = false }) {
  const [openState, setOpen] = useState(!!defaultOpen);
  const open = embedded || openState;
  const network = project?.network ?? project?.record?.network ?? 'mainnet';
  const [focus, setFocus] = useState(null);
  const active = open && !!project?.id;
  const readCoins = useCallback(async signal => {
    const data = await getInstancesFull(project.id, { signal });
    const checked = readEventHoldings(data, Date.now(), project);
    if (!checked.complete) return null;
    return {
      receivedAt: Math.floor(Date.now() / 1000),
      instances: checked.coins.filter(coin => !coin.child),
      children: { sompi: childSompi(data), rows: childRows(data) },
    };
  }, [project]);
  const readHistory = useCallback(signal => getHistory(project.id, {signal}), [project.id]);
  const readTip = useCallback(signal => readChainTip('mainnet', {signal}), []);
  const holdings = useObservedRead(readCoins, active, 20000)?.value;
  const history = useObservedRead(readHistory, active, 60000)?.value;
  const tip = useObservedRead(readTip, active, 30000)?.value;
  const instances = holdings?.instances;
  const children = holdings?.children;
  const rootEl = useRef(null);
  const tocEl = useRef(null);
  const activeRef = useRef('');
  const lockUntil = useRef(0);
  const endEl = useRef(null);
  const scrollerOf = (el) => {
    let n = el?.parentNode;
    while (n) {
      if (n.nodeType === 1) {
        const oy = getComputedStyle(n).overflowY;
        if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight + 1) return n;
      }
      n = n.parentNode || n.host || null;
    }
    return document.scrollingElement || document.documentElement;
  };
  // Edge fades on the tab row show that more sections are off to the side.
  const fade = () => {
    const nav = tocEl.current;
    if (!nav) return;
    const more = nav.scrollWidth - nav.clientWidth;
    nav.classList.toggle('fade-l', nav.scrollLeft > 2);
    nav.classList.toggle('fade-r', more > 2 && nav.scrollLeft < more - 2);
  };
  function revealFocusedSection(event) {
    const nav = event.currentTarget;
    const link = event.target;
    if (!link.matches('.ed-toc-link:focus-visible') || nav.scrollWidth <= nav.clientWidth) return;
    const row = nav.getBoundingClientRect();
    const item = link.getBoundingClientRect();
    if (item.left < row.left + 32 || item.right > row.right - 32) {
      nav.scrollBy({left: item.left - row.left + (item.width - row.width) / 2, behavior: 'instant'});
      fade();
    }
  }
  const setActive = (id) => {
    activeRef.current = id;
    const nav = tocEl.current;
    if (!nav) return;
    nav.querySelectorAll('.ed-toc-link').forEach((b) => {
      const on = b.getAttribute('data-toc') === id;
      b.classList.toggle('is-on', on);
      if (on) {
        b.setAttribute('aria-current', 'true');
        // keep the active tab visible inside the sideways scrolling row, without moving the panel
        const left = b.offsetLeft - (nav.clientWidth - b.offsetWidth) / 2;
        nav.scrollTo({ left: Math.max(0, left), behavior: 'auto' });
        fade();
      } else b.removeAttribute('aria-current');
    });
  };
  // The section whose heading is nearest the top of the panel, among those scrolled past it.
  const spy = () => {
    if (Date.now() < lockUntil.current) return;
    const root = rootEl.current;
    if (!root) return;
    const secs = [...root.querySelectorAll('.ed-sec')];
    if (!secs.length) return;
    const sc = scrollerOf(root);
    const top = sc.getBoundingClientRect ? sc.getBoundingClientRect().top : 0;
    let cur = secs[0];
    const navSpy = tocEl.current;
    const pinH = navSpy && getComputedStyle(navSpy).position === 'sticky' ? navSpy.getBoundingClientRect().height + 12 : 24;
    for (const sct of secs) if (sct.getBoundingClientRect().top - top <= pinH) cur = sct;
    if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2) cur = secs[secs.length - 1];
    const id = cur.getAttribute('data-details-section');
    if (id !== activeRef.current) setActive(id);
  };
  // Scrolls the Details panel's own scroll container (the sheet body), so the section heading
  // lands at the top of the panel. document.getElementById cannot see inside the sheet's shadow root.
  const jump = (id) => {
    const root = rootEl.current;
    const el = root?.querySelector('#ed-sec-' + id);
    if (!el) return;
    const sc = scrollerOf(el);
    const scTop = sc.getBoundingClientRect ? sc.getBoundingClientRect().top : 0;
    const head = el.querySelector('.ed-sec-title') || el;
    // On phones the section chips stay pinned at the top of the sheet, so stop below them.
    const navNow = tocEl.current;
    const pinned = navNow && getComputedStyle(navNow).position === 'sticky' ? navNow.getBoundingClientRect().height + 4 : 0;
    const target = Math.max(0, sc.scrollTop + head.getBoundingClientRect().top - scTop - 14 - pinned);
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    lockUntil.current = Date.now() + (reduce ? 100 : 1200);
    setActive(id);
    sc.scrollTo({ top: target, behavior: reduce ? 'auto' : 'smooth' });
    el.querySelector('.ed-sec-title')?.focus({ preventScroll: true });
  };
  // The event's own page can open Details on one part (Covex.page.details(part) in the site kit).
  useEffect(() => {
    const on = (e) => {
      const id = PART_TO_SECTION[e?.detail] || (SECTIONS.some(([s]) => s === e?.detail) ? e.detail : '');
      if (id) window.setTimeout(() => jump(id), 30);
    };
    window.addEventListener('covex:details-part', on);
    return () => window.removeEventListener('covex:details-part', on);
  }, []);
  useEffect(() => {
    if (!openSignal) return;
    setOpen(true);
    window.setTimeout(() => document.getElementById('event-details')?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 30);
  }, [openSignal]);
  const d0 = useMemo(() => buildEventDetails(project, { instances, tip, history }), [project, instances, tip, history]);
  const d = useMemo(() => withChildren(d0, children), [d0, children]);
  const atAll = useAddressCoins(open ? project : null);
  // Other listed events, so a coin at an address two events share is never counted for both, and so
  // a replaced event can say so here (Explore cards carry no such paragraph).
  const listed = useObservedRead(readListed, active, 60000)?.value;
  const at = useMemo(() => ownAddressCoins(project, atAll, holdings?.instances, listed), [project, atAll, holdings, listed]);
  const complete = d.contracts.length > 0 && at !== null;
  const fixed = holdings && complete ? extraAddressSompi(at, d.coins) : null;
  const replacedNote = useMemo(() => {
    if (!Array.isArray(listed) || !project?.id) return '';
    const sompi = (d.coins || []).reduce((n, c) => { try { return n + BigInt(c.value ?? 0); } catch { return n; } }, 0n);
    return eventListNote({ project, sompi: sompi.toString() }, listed, false);
  }, [listed, project, d.coins]);
  const locked = fixed === null ? null : BigInt(d.lockedSompi) + fixed;
  const [pickState, setPick] = useState('');
  const pick = d.contracts.some((c) => c.name === pickState) ? pickState : (d.contracts[0]?.name || '');
  const onLine = (c, line) => { setPick(c); setFocus({ c, line }); };
  const fees = useMemo(() => feeRows(d), [d]);
  const timing = useMemo(() => timingRows(d, tip), [d, tip]);
  const settle = useMemo(() => settlementRows(d), [d]);
  const shown = SECTIONS.filter(([id]) => (id === 'fees' ? fees.length > 0 : id === 'timing' ? timing.length > 0 : id === 'settlement' ? settle.length > 0 : true));
  const has = (id) => shown.some(([s]) => s === id);
  // Enough space under the last section so even its heading can reach the top of the panel.
  useEffect(() => {
    if (!open) return undefined;
    const root = rootEl.current;
    const end = endEl.current;
    if (!root || !end) return undefined;
    const sc = scrollerOf(root);
    const fit = () => {
      const secs = root.querySelectorAll('.ed-sec');
      const last = secs[secs.length - 1];
      if (!last) return;
      const lh = last.querySelector('.ed-sec-title') || last;
      // Measure the content up to the spacer. Resetting its height here can
      // clamp scrollTop and feed rounded scrollHeight back into the observer.
      const below = end.getBoundingClientRect().top - lh.getBoundingClientRect().top;
      const padding = parseFloat(getComputedStyle(sc).paddingBottom) || 0;
      const height = Math.max(0, Math.ceil(sc.clientHeight - below - padding - 14)) + 'px';
      if (end.style.height !== height) end.style.height = height;
    };
    fit();
    sc.addEventListener('scroll', spy, { passive: true });
    spy();
    const nav = tocEl.current;
    nav?.addEventListener('scroll', fade, { passive: true });
    fade();
    // Apply layout changes after observer delivery, coalescing font loads,
    // panels opening and viewport resizes into one measurement per frame.
    let frame = null;
    const schedule = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => { frame = null; fit(); fade(); });
    };
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    ro?.observe(root);
    if (nav) ro?.observe(nav);
    if (sc.nodeType === 1) ro?.observe(sc);
    window.addEventListener('resize', schedule);
    return () => {
      ro?.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
      nav?.removeEventListener('scroll', fade);
      sc.removeEventListener('scroll', spy);
      window.removeEventListener('resize', schedule);
    };
  }, [open, shown.length, d.contracts.length]);
  const text = overviewText(d);
  const terms = participationTerms(d);
  return (
    <section className="ed" id="event-details" data-covex-details="event" aria-labelledby="event-details-title" ref={rootEl}>
      <div className="ed-head">
        <div className="ed-head-text">
          <h2 id="event-details-title" className="ed-h2">Details</h2>
          <p className="ed-head-sub">The covenant code, its rules, its coins and its history, read from the deployed source and from Kaspa. The creator cannot edit or hide this section.</p>
        </div>
        {embedded ? null : <button type="button" className="ed-btn ed-head-act" aria-expanded={open} aria-controls="event-details-body" onClick={() => setOpen((v) => !v)}>{open ? 'Hide details' : 'Show details'}</button>}
      </div>
      {open ? (
        <div id="event-details-body" className="ed-body">
          <nav className="ed-toc" aria-label="Details sections" ref={tocEl} onFocus={revealFocusedSection}>
            {shown.map(([id, title]) => (
              <button key={id} type="button" className="ed-toc-link" data-toc={id} onClick={() => jump(id)}>{title}</button>
            ))}
          </nav>

          <Section id="overview" title="Overview">
            <PublishedSource key={project.id+':'+project.revision+':'+d.ui.version} project={project} d={d} view="overview" />
            <Rows rows={[
              ['Status', d.listed ? 'Listed on Explore' : 'Not listed on Explore'],
              d.contracts.some(c => c.name) ? ['Contract names', d.contracts.map(c => c.name).filter(Boolean).join(', ')] : null,
              ['Locked now', locked === null ? 'Awaiting complete data' : kasText(locked)],
              ['Output data received', holdings?.receivedAt ? utcText(holdings.receivedAt) : 'Awaiting complete data'],
              ['Refunds', terms.refund],
              ['External conditions', terms.external],
            ]} />
            {replacedNote ? <p className="ed-lede" data-details-replaced="1">{replacedNote}</p> : null}
            {text ? <p className="ed-overview-text" data-details-overview="1">
              <strong>{String(d.summary || '').trim() ? 'Creator description' : 'Code summary'}</strong> <bdi>{text}</bdi>
            </p> : null}
          </Section>

          <Section id="value" title="Value">
            <CoinsGroup project={project} d={d} tip={tip} deviceKeys={deviceKeys} at={at} fixed={fixed} />
          </Section>

          <Section id="how" title="How it works">
            <RulesGroup d={d} onLine={onLine} pick={pick} setPick={setPick} />
            {runSteps ? <article className="ed-card">{runSteps}</article> : null}
          </Section>

          {has('fees') ? (
            <Section id="fees" title="Fees and payouts">
              <article className="ed-card"><CategoryRows network={network} rows={fees} /></article>
            </Section>
          ) : null}

          {has('timing') ? (
            <Section id="timing" title="Timing">
              <article className="ed-card"><CategoryRows network={network} rows={timing} /></article>
            </Section>
          ) : null}

          {has('settlement') ? (
            <Section id="settlement" title="Settlement and protections">
              <article className="ed-card"><CategoryRows network={network} rows={settle} /></article>
            </Section>
          ) : null}

          <Section id="identity" title="Identity">
            <Rows rows={[
              ['Event id', <IdRow key="i" value={d.id} label="Event id" />],
              ...d.roots.map((r) => [d.roots.length > 1 ? 'Covenant id, ' + r.contract : 'Covenant id', r.covenantId ? <IdRow key={'c' + r.txid} value={r.covenantId} label="Covenant id" /> : 'A plain script coin with no covenant id']),
              ...d.contracts.map((c) => [d.contracts.length > 1 ? 'Code hash, ' + c.name : 'Code hash', <IdRow key={'h' + c.name} value={c.codeHash || c.scriptHash} label="Code hash" />]),
              d.creator.address ? ['Creator address', <IdRow key="c" value={d.creator.address} network={network} kind="address" label="Creator address" />] : null,
              ...d.roots.map((r) => [d.roots.length > 1 ? 'Creation transaction, ' + r.contract : 'Creation transaction', <IdRow key={'t' + r.txid} value={r.txid} network={network} kind="txid" label="Creation transaction" />]),
            ]} />
            <HistoryGroup d={d} />
          </Section>

          <Section id="source" title="Source code">
            {/* Readable SilverScript first (comments stripped), then hashes and checks; script hex and opcodes stay collapsed below. */}
            <Picker d={d} pick={pick} setPick={setPick} />
            {d.contracts.filter((c) => d.contracts.length < 2 || c.name === pick).map((c) => <SourceView key={c.name} c={c} focus={focus?.c === c.name ? focus : null} open />)}
            <CodeGroup project={project} d={d} pick={pick} setPick={setPick} hidePicker compiledCollapsed />
          </Section>

          <Section id="inspect" title="Inspect">
            {/* Source, Script, Opcodes, Website, Logic, Activity, Verify and Recovery, with Covenant X-Ray and Remix. */}
            <PublishedSource key={'inspect:'+project.id+':'+project.revision+':'+d.ui.version} project={project} d={d} view="inspect" />
          </Section>
          <div className="ed-end" ref={endEl} aria-hidden="true" />
        </div>
      ) : null}
    </section>
  );
}
