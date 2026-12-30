import { useCallback, useEffect, useState } from 'react';
import { getInstancesFull, postHintSoon } from '../lib/platform/api.js';
import { readChainTip } from '../lib/composer/nowDaa.js';
import { observedStepCoins } from '../lib/platform/stepReadings.js';
import { deriveSteps, buildSecretStep, sendDerived, findKeptSecret, secretMatches } from '../lib/platform/derivedSteps.js';
import { archivedRounds } from '../lib/eventRound.js';
import { idbStore } from '../lib/platform/session.js';
import { submitCovenantSpend } from '../lib/submitCovenantSpend.js';
import { summarize } from '../lib/platform/txSign.js';
import { kasText } from '../lib/platform/kindView.js';
import { formatDaaDeadline, formatUtcEstimate } from '../lib/daa.js';
import { useObservedRead } from '../components/useObservedRead.js';

async function readDerived(project, signal, deps = {}) {
  const feed = deps.feed || archivedRounds(signal);
  const contracts = (project.record?.contracts || []).filter(c => feed.reads(c.source)).map(c => c.name);
  if (!contracts.length) return { steps: [], tip: null };
  const [tip, response] = await Promise.all([
    (deps.readTip || readChainTip)('mainnet', { signal }),
    (deps.read || getInstancesFull)(project.id, { signal }),
  ]);
  signal?.throwIfAborted();
  const scoped = { ...project, record: { ...project.record, steps: contracts.map(contract => ({ contract })) } };
  const { rows, daa } = observedStepCoins(scoped, response);
  const steps = [];
  for (const row of rows.slice(0, 8)) {
    const inst = { ...row, daa: daa.get(row.txid + ':' + row.index) };
    steps.push(...await deriveSteps(project, inst, tip, feed, deps.nowMs ?? Date.now()));
  }
  signal?.throwIfAborted();
  return { steps, tip };
}

const utc = sec => formatUtcEstimate(Number(sec)).replace(/^about /, '');
function price(e8) {
  const n = BigInt(e8);
  const frac = (n % 100000000n).toString().padStart(8, '0').replace(/0+$/, '').padEnd(2, '0');
  return '$' + (n / 100000000n) + '.' + frac;
}
const keyOf = s => s.entry + ':' + s.inst.txid + ':' + s.inst.index;

function explain(s, tip) {
  const gate = BigInt(s.gate) > 0n ? formatDaaDeadline(s.gate, tip?.daa).line : '';
  if (s.kind === 'signed') {
    const span = 'between ' + utc(s.window.from) + ' and ' + utc(s.window.to);
    if (s.status === 'waiting_for_round') return 'Opens when a signed round from ' + span + ' is available.' + (gate && BigInt(s.gate) > BigInt(tip?.daa || 0) ? ' Also needs ' + gate + '.' : '');
    if (s.status === 'no_round') return 'No usable signed round was found from ' + span + '.';
    const r = s.round;
    const what = 'Posts the earliest signed round, ' + price(r.price_e8) + ' at ' + utc(r.ts) + '.';
    return s.status === 'ready' ? what : what + ' Opens at ' + gate + '.';
  }
  if (s.kind === 'secret') return s.status === 'ready' ? 'Reveals the secret this covenant committed to when it was created.' : 'Opens at ' + gate + '.';
  return s.status === 'ready' ? 'Ready now. Anyone can send this step.' : 'Opens at ' + gate + '.';
}

function SecretStep({ item, busy, onRun }) {
  const [kept, setKept] = useState('');
  const [typed, setTyped] = useState('');
  useEffect(() => {
    let alive = true;
    findKeptSecret(item.commit, idbStore()).then(s => { if (alive) setKept(s); }).catch(() => {});
    return () => { alive = false; };
  }, [item.commit]);
  const secret = kept || secretMatches(typed, item.commit);
  const id = 'ds-secret-' + item.entry;
  return (
    <div className="ds-secret">
      {kept ? <p className="ps-fine">This browser holds the matching secret.</p> : (
        <>
          <label className="ps-fine" htmlFor={id}>This browser does not hold the secret. Open this page in the browser that created the event, or paste the secret here.</label>
          <input id={id} className="ds-input" type="password" autoComplete="off" spellCheck={false} placeholder="64 hex characters" value={typed} onChange={e => setTyped(e.target.value)} />
          {typed && !secret ? <p className="ps-fine" role="status">That secret does not match this covenant.</p> : null}
        </>
      )}
      <button type="button" className="ds-btn" disabled={busy || !secret} onClick={() => onRun(secret)}>{busy ? 'Review in progress' : item.label}</button>
    </div>
  );
}

export default function DerivedSteps({ project, reviews, heading = true, emptyNote = false }) {
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [version, setVersion] = useState(0);
  const read = useCallback(signal => readDerived(project, signal), [project]);
  const status = useObservedRead(read, version + 1, 30000, 18000);
  const steps = status?.value?.steps || [];
  const tip = status?.value?.tip;

  const run = async (item, secret) => {
    const id = keyOf(item);
    setBusy(id); setNote('');
    try {
      const txid = await reviews.run(async signal => {
        const prepare = s => item.kind === 'secret' ? buildSecretStep(project, s, secret, tip) : { plan: s.plan, fee: s.fee };
        const first = prepare(item);
        const summary = summarize(first.plan, { fee: BigInt(first.fee), fromWallet: 0n, change: 0n }, '');
        summary.publicStep = { label: item.label, outpoint: item.inst.txid + ':' + item.inst.index, value: item.inst.value };
        const yes = await reviews.ask('spend', { summary, project: project.record.name }, signal);
        if (!yes) throw new Error('Step cancelled. No transaction sent.');
        const now = await readDerived(project, signal);
        const current = now.steps.find(s => keyOf(s) === id && s.status === 'ready');
        const again = current && prepare(current);
        if (!again || JSON.stringify(again.plan) !== JSON.stringify(first.plan)) throw new Error('The step changed. Review it again.');
        const post = async body => { signal.throwIfAborted(); return { ok: true, status: 200, reply: await submitCovenantSpend(body, { signal }) }; };
        const out = await sendDerived(current, again.plan, now.tip, post);
        if (out.payload_hex) postHintSoon({ project_id: project.id, txid: out.txid, payload_hex: out.payload_hex }).catch(() => {});
        return out.txid;
      });
      setNote('Node accepted transaction ' + txid + '. Awaiting confirmation.');
      setVersion(v => v + 1);
    } catch (err) {
      setNote(String(err.message || err).slice(0, 320));
    } finally { setBusy(''); }
  };

  return (
    <div className="ds-wrap" data-derived-steps="1">
      {heading ? <h5 className="ps-h3">Public actions</h5> : null}
      {!status ? <p role="status" className="ps-fine">Checking the covenant steps</p> :
        status.status !== 'ok' ? <div className="ds-row"><p className="ps-fine" role="status">The covenant steps could not be checked right now.</p><button type="button" className="ds-btn ds-btn-quiet" onClick={() => setVersion(v => v + 1)}>Check again</button></div> :
        !steps.length ? (heading || emptyNote ? <p className="ps-fine">No action is due right now.</p> : null) : (
          <div className="ds-list">
            {steps.map(s => {
              const id = keyOf(s);
              return (
                <div key={id} className="ds-item" data-derived-step={s.entry}>
                  <div className="ps-item-name">{s.label}</div>
                  <p className="ps-fine">{explain(s, tip)}</p>
                  {s.fee ? <p className="ps-fine">Network fee {kasText(s.fee)}, paid by the covenant coin. No wallet needed.</p> : null}
                  {s.status !== 'ready' ? null : s.kind === 'secret'
                    ? <SecretStep item={s} busy={!!busy} onRun={secret => run(s, secret)} />
                    : <button type="button" className="ds-btn" disabled={!!busy} onClick={() => run(s)}>{busy === id ? 'Review in progress' : s.label}</button>}
                </div>
              );
            })}
          </div>
        )}
      {note ? <p className="ps-fine ds-note" role="status">{note}</p> : null}
    </div>
  );
}
