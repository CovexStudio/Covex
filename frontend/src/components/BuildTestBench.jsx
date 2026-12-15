// BuildTestBench (grokbot3 CS-30, owner t246u). Build's test bench: the creator writes test cases for
// their own compiled covenant and runs them on the Kaspa engine before deploying. Any entry, typed
// arguments, signatures from named test keys, the coin amount, the lock time, and the outputs.
// Nothing is signed by a wallet and nothing is sent. Knows no event and no kind.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Plus, X } from '../lib/routeIcons.js';
import { ChainId } from './ChainId.jsx';
import { contractOf, typeOf, typeText } from '../lib/platform/covenantKit.js';
import {
  testKey, kasText, ctorParamsOf, ctorText, ctorArgs, newTest, newLeg, runTest, benchCompile, startState,
  loadBench, saveBench, exportBench, importBench,
} from '../lib/platform/testBench.js';
import './buildTestBench.css';

const INPUT = 'tb-input';

function KeyPick({ value, keys, onChange, label, allowEmpty, emptyText, allowTyped = true }) {
  const isKey = String(value || '').startsWith('key:');
  const mode = isKey ? value : (value ? 'typed' : '');
  return (
    <span className="tb-keypick">
      <select className={INPUT} aria-label={label} value={mode} onChange={(e) => {
        const v = e.target.value;
        onChange(v === 'typed' ? ' ' : v);
      }}>
        {allowEmpty ? <option value="">{emptyText}</option> : null}
        {keys.map((k) => <option key={k} value={`key:${k}`}>{`Test key ${k}`}</option>)}
        {allowTyped ? <option value="typed">Type a value</option> : null}
      </select>
      {mode === 'typed' ? (
        <input className={`${INPUT} tb-mono`} aria-label={`${label}, typed`} value={String(value).trim()} spellCheck={false} autoCapitalize="none" placeholder="hex" onChange={(e) => onChange(e.target.value || ' ')} />
      ) : null}
    </span>
  );
}

function ArgField({ param, value, keys, onChange }) {
  const t = param.type;
  const label = `${param.name} (${typeText(t)})`;
  let control;
  if (t.kind === 'sig') {
    control = <KeyPick label={label} value={value} keys={keys} onChange={onChange} allowEmpty emptyText="No signature" allowTyped={false} />;
  } else if (t.kind === 'pubkey') {
    control = <KeyPick label={label} value={value} keys={keys} onChange={onChange} allowEmpty={false} />;
  } else if (t.kind === 'bool') {
    control = (
      <select className={INPUT} aria-label={label} value={String(value || 'false')} onChange={(e) => onChange(e.target.value)}>
        <option value="true">true</option>
        <option value="false">false</option>
      </select>
    );
  } else {
    const hint = t.kind === 'int' ? 'whole number' : t.kind === 'string' ? 'text' : (t.kind === 'fixed_array' || t.kind === 'array') ? 'items, comma separated' : t.kind === 'datasig' ? 'hex, or msg:key:text' : 'hex';
    control = <input className={`${INPUT} ${t.kind === 'int' ? '' : 'tb-mono'}`} aria-label={label} value={value ?? ''} placeholder={hint} spellCheck={false} autoCapitalize="none" inputMode={t.kind === 'int' ? 'numeric' : 'text'} onChange={(e) => onChange(e.target.value)} />;
  }
  return (
    <label className="tb-field">
      <span className="tb-label">{param.name} <span className="tb-type">{typeText(t)}</span></span>
      {control}
    </label>
  );
}

function OutputRow({ out, index, fields, current, onChange, onRemove }) {
  return (
    <div className="tb-output">
      <div className="tb-row">
        <label className="tb-field tb-grow">
          <span className="tb-label">Output {index + 1}</span>
          <select className={INPUT} value={out.kind} onChange={(e) => onChange({ ...out, kind: e.target.value })}>
            <option value="same">This covenant, same state</option>
            <option value="state">This covenant, new state</option>
            <option value="redeem">Another redeem script</option>
          </select>
        </label>
        <label className="tb-field tb-amount">
          <span className="tb-label">Amount in KAS</span>
          <input className={INPUT} inputMode="decimal" value={out.amount} onChange={(e) => onChange({ ...out, amount: e.target.value })} />
        </label>
        <button type="button" className="tb-icon" aria-label={`Remove output ${index + 1}`} onClick={onRemove}><X size={16} aria-hidden="true" /></button>
      </div>
      {out.kind === 'state' ? (
        <div className="tb-grid">
          {fields.map((f) => (
            <label key={f.name} className="tb-field">
              <span className="tb-label">{f.name} <span className="tb-type">{typeText(f.type)}</span></span>
              <input className={`${INPUT} tb-mono`} value={out.state?.[f.name] ?? ''} placeholder={`now ${Array.isArray(current[f.name]) ? current[f.name].join(', ') : String(current[f.name] ?? '')}`} spellCheck={false} autoCapitalize="none" onChange={(e) => onChange({ ...out, state: { ...(out.state || {}), [f.name]: e.target.value } })} />
            </label>
          ))}
          {!fields.length ? <p className="tb-note">This contract keeps no state fields.</p> : null}
        </div>
      ) : null}
      {out.kind === 'redeem' ? (
        <label className="tb-field">
          <span className="tb-label">Redeem script, hex</span>
          <textarea className={`${INPUT} tb-mono tb-area`} rows={2} value={out.redeem || ''} spellCheck={false} onChange={(e) => onChange({ ...out, redeem: e.target.value })} />
        </label>
      ) : null}
    </div>
  );
}

// buildform G7: one more covenant input of a joined test.
function InputRow({ leg, index, contract, keys, fields, current, onChange, onRemove }) {
  const set = (patch) => onChange({ ...leg, ...patch });
  const entry = leg.kind === 'same' || leg.kind === 'state' ? contract.entries[leg.entry] : null;
  return (
    <div className="tb-output" data-testid="bench-input">
      <div className="tb-row">
        <label className="tb-field tb-grow">
          <span className="tb-label">Input {index + 2}</span>
          <select className={INPUT} value={leg.kind} onChange={(e) => set({ kind: e.target.value })}>
            <option value="same">Another coin of this contract</option>
            <option value="state">A coin of this contract in another state</option>
            <option value="source">A coin of another contract</option>
            <option value="raw">Any script, witness in hex</option>
          </select>
        </label>
        <label className="tb-field tb-amount">
          <span className="tb-label">Amount in KAS</span>
          <input className={INPUT} inputMode="decimal" value={leg.amount} onChange={(e) => set({ amount: e.target.value })} />
        </label>
        <button type="button" className="tb-icon" aria-label={`Remove input ${index + 2}`} onClick={onRemove}><X size={16} aria-hidden="true" /></button>
      </div>
      <label className="tb-field">
        <span className="tb-label">Covenant id, empty for the simulation id</span>
        <input className={`${INPUT} tb-mono`} value={leg.covenantId || ''} spellCheck={false} autoCapitalize="none" onChange={(e) => set({ covenantId: e.target.value })} />
      </label>
      {leg.kind === 'state' ? (
        <div className="tb-grid">
          {fields.map((f) => (
            <label key={f.name} className="tb-field">
              <span className="tb-label">{f.name} <span className="tb-type">{typeText(f.type)}</span></span>
              <input className={`${INPUT} tb-mono`} value={leg.state?.[f.name] ?? ''} placeholder={`now ${Array.isArray(current[f.name]) ? current[f.name].join(', ') : String(current[f.name] ?? '')}`} spellCheck={false} autoCapitalize="none" onChange={(e) => set({ state: { ...(leg.state || {}), [f.name]: e.target.value } })} />
            </label>
          ))}
        </div>
      ) : null}
      {leg.kind === 'same' || leg.kind === 'state' ? (
        <>
          <label className="tb-field">
            <span className="tb-label">Entry</span>
            <select className={INPUT} value={leg.entry} onChange={(e) => set({ entry: e.target.value, args: defaultArgs(contract.entries[e.target.value], keys) })}>
              <option value="">Pick an entry</option>
              {Object.keys(contract.entries).map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          {entry && entry.params.length ? (
            <div className="tb-grid">
              {entry.params.map((p) => <ArgField key={p.name} param={p} keys={keys} value={leg.args?.[p.name] ?? ''} onChange={(v) => set({ args: { ...(leg.args || {}), [p.name]: v } })} />)}
            </div>
          ) : null}
        </>
      ) : null}
      {leg.kind === 'source' ? (
        <>
          <label className="tb-field">
            <span className="tb-label">SilverScript source of its contract</span>
            <textarea className={`${INPUT} tb-mono tb-area`} rows={5} value={leg.source || ''} spellCheck={false} onChange={(e) => set({ source: e.target.value })} />
          </label>
          <label className="tb-field">
            <span className="tb-label">Its constructor values, JSON by name or in order</span>
            <textarea className={`${INPUT} tb-mono tb-area`} rows={2} value={leg.ctor || ''} placeholder='{"owner": "key:alice", "keys": ["key:alice", "key:bob"]}' spellCheck={false} onChange={(e) => set({ ctor: e.target.value })} />
          </label>
          <div className="tb-row">
            <label className="tb-field tb-grow">
              <span className="tb-label">Entry</span>
              <input className={`${INPUT} tb-mono`} value={leg.entry} spellCheck={false} autoCapitalize="none" onChange={(e) => set({ entry: e.target.value.trim() })} />
            </label>
          </div>
          <label className="tb-field">
            <span className="tb-label">Its arguments, JSON by name</span>
            <textarea className={`${INPUT} tb-mono tb-area`} rows={2} value={typeof leg.argsText === 'string' ? leg.argsText : JSON.stringify(leg.args || {})} spellCheck={false} onChange={(e) => { let args = leg.args; try { args = JSON.parse(e.target.value || '{}'); } catch { /* keep the last good */ } set({ argsText: e.target.value, args }); }} />
          </label>
        </>
      ) : null}
      {leg.kind === 'raw' ? (
        <>
          <label className="tb-field">
            <span className="tb-label">Redeem script, hex</span>
            <textarea className={`${INPUT} tb-mono tb-area`} rows={2} value={leg.redeem || ''} spellCheck={false} onChange={(e) => set({ redeem: e.target.value })} />
          </label>
          <label className="tb-field">
            <span className="tb-label">Witness, hex</span>
            <textarea className={`${INPUT} tb-mono tb-area`} rows={2} value={leg.witness || ''} spellCheck={false} onChange={(e) => set({ witness: e.target.value })} />
          </label>
        </>
      ) : null}
    </div>
  );
}

function resultWords(r) {
  if (!r) return '';
  if (r.running) return 'Running';
  if (r.error) return 'Could not run';
  return r.result.ok ? 'As expected' : 'Not as expected';
}

export function defaultArgs(entry, keys) {
  const out = {};
  for (const p of entry?.params || []) {
    if ((p.type.kind === 'sig' || p.type.kind === 'pubkey') && keys[0]) out[p.name] = `key:${keys[0]}`;
    else if (p.type.kind === 'bool') out[p.name] = 'true';
    else if (p.type.kind === 'int') out[p.name] = '0';
  }
  return out;
}

function TestCard({ test, contract, keys, current, result, fresh, onChange, onRun, onCopy, onRemove }) {
  const entry = contract.entries[test.entry];
  const ref = useRef(null);
  useEffect(() => { if (fresh && ref.current) ref.current.open = true; }, [fresh]);
  const words = resultWords(result);
  const set = (patch) => onChange({ ...test, ...patch });
  return (
    <details ref={ref} className="tb-test" data-testid="bench-test">
      <summary className="tb-test-summary">
        <span className="tb-test-name">{test.name || 'Untitled test'}</span>
        <span className={`tb-test-state ${result?.result?.ok ? 'tb-ok' : result?.result || result?.error ? 'tb-bad' : ''}`}>{words || (test.expect === 'refuse' ? 'Should be refused' : 'Should pass')}</span>
        <ChevronDown size={16} className="build-fold-chevron" aria-hidden="true" />
      </summary>
      <div className="tb-test-body">
        <div className="tb-row">
          <label className="tb-field tb-grow">
            <span className="tb-label">Name</span>
            <input className={INPUT} value={test.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} />
          </label>
          <label className="tb-field tb-grow">
            <span className="tb-label">Entry</span>
            <select className={INPUT} value={test.entry} onChange={(e) => set({ entry: e.target.value, args: defaultArgs(contract.entries[e.target.value], keys) })}>
              <option value="">Pick an entry</option>
              {Object.keys(contract.entries).map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label className="tb-field tb-grow">
            <span className="tb-label">Expect</span>
            <select className={INPUT} value={test.expect} onChange={(e) => set({ expect: e.target.value })}>
              <option value="pass">Should pass</option>
              <option value="refuse">Should be refused</option>
            </select>
          </label>
        </div>
        {entry && entry.params.length ? (
          <div className="tb-grid">
            {entry.params.map((p) => (
              <ArgField key={p.name} param={p} keys={keys} value={test.args?.[p.name] ?? ''} onChange={(v) => set({ args: { ...(test.args || {}), [p.name]: v } })} />
            ))}
          </div>
        ) : entry ? <p className="tb-note">This entry takes no arguments.</p> : null}
        <div className="tb-row">
          <label className="tb-field tb-amount">
            <span className="tb-label">Coin amount in KAS</span>
            <input className={INPUT} inputMode="decimal" value={test.input} onChange={(e) => set({ input: e.target.value })} />
          </label>
          <label className="tb-field tb-amount">
            <span className="tb-label">Lock time, DAA score</span>
            <input className={INPUT} inputMode="numeric" value={test.lockTime} onChange={(e) => set({ lockTime: e.target.value })} />
          </label>
        </div>
        <div className="tb-outputs" data-testid="bench-inputs">
          {(test.inputs || []).length ? (
            <label className="tb-field">
              <span className="tb-label">Covenant id of this coin, empty for the simulation id</span>
              <input className={`${INPUT} tb-mono`} value={test.covenantId || ''} spellCheck={false} autoCapitalize="none" onChange={(e) => set({ covenantId: e.target.value })} />
            </label>
          ) : null}
          {(test.inputs || []).map((leg, i) => (
            <InputRow key={i} leg={leg} index={i} contract={contract} keys={keys} fields={contract.fields} current={current}
              onChange={(next) => set({ inputs: test.inputs.map((x, j) => (j === i ? next : x)) })}
              onRemove={() => set({ inputs: test.inputs.filter((_, j) => j !== i) })} />
          ))}
          {(test.inputs || []).length < 7 ? (
            <button type="button" className="covex-btn-ghost tb-btn" data-testid="bench-add-input" onClick={() => set({ inputs: [...(test.inputs || []), newLeg(test.entry)] })}>
              <Plus size={15} aria-hidden="true" /> Add a covenant input
            </button>
          ) : null}
          {(test.inputs || []).length ? <p className="tb-note">This test spends {(test.inputs || []).length + 1} coins in one transaction. Each input can be signed by a test key. The lock time applies to joined runs.</p> : null}
        </div>
        <div className="tb-outputs">
          {(test.outputs || []).map((o, i) => (
            <OutputRow key={i} out={o} index={i} fields={contract.fields} current={current}
              onChange={(next) => set({ outputs: test.outputs.map((x, j) => (j === i ? next : x)) })}
              onRemove={() => set({ outputs: test.outputs.filter((_, j) => j !== i) })} />
          ))}
          {(test.outputs || []).length < 8 ? (
            <button type="button" className="covex-btn-ghost tb-btn" onClick={() => set({ outputs: [...(test.outputs || []), { kind: 'same', amount: '0.5', state: {}, redeem: '' }] })}>
              <Plus size={15} aria-hidden="true" /> Add an output
            </button>
          ) : null}
        </div>
        <div className="tb-actions">
          <button type="button" className="covex-btn-mint tb-btn" disabled={result?.running} onClick={onRun} data-testid="bench-run">Run this test</button>
          <button type="button" className="covex-btn-ghost tb-btn" onClick={onCopy}>Copy test</button>
          <button type="button" className="covex-btn-ghost tb-btn" onClick={onRemove}>Remove</button>
        </div>
        {result?.error ? <p className="tb-result tb-bad" role="alert">{result.error}</p> : null}
        {result?.result ? (
          <div className="tb-result" role="status">
            <p className={result.result.ok ? 'tb-ok' : 'tb-bad'}>
              {result.result.ok ? 'As expected. ' : 'Not as expected. '}
              {result.result.accepted ? 'The engine accepted this spend.' : `The engine refused it. ${result.result.text}`}
            </p>
            {result.result.inputCount > 1 ? <p className="tb-note">Ran {result.result.inputCount} inputs together.</p> : null}
            <p className="tb-note">Signature script {result.result.scriptBytes} bytes. Estimated network fee {kasText(BigInt(result.result.fee))} KAS.</p>
            <details className="tb-detail">
              <summary>Engine detail</summary>
              <p className="tb-mono tb-wrap">Engine: {result.result.reason || 'no reason given'}</p>
              <p className="tb-mono tb-wrap">Witness: {result.result.witnessHex}</p>
              {result.result.sighash ? <p className="tb-mono tb-wrap">Signed sighash: {result.result.sighash}</p> : null}
            </details>
          </div>
        ) : null}
      </div>
    </details>
  );
}

export default function BuildTestBench({ source, compiled, fetchImpl }) {
  const contract = useMemo(() => {
    if (!compiled?.success || !compiled?.abi?.contracts || !compiled?.script_hex) return null;
    try { return contractOf(compiled); } catch { return null; }
  }, [compiled]);
  const name = contract?.name || '';
  const [bench, setBench] = useState(() => loadBench(name));
  const [results, setResults] = useState({});
  const [note, setNote] = useState('');
  const [newKey, setNewKey] = useState('');
  const [freshId, setFreshId] = useState('');
  const compileCache = useRef({ key: '', data: null });
  const fileRef = useRef(null);

  useEffect(() => { setBench(loadBench(name)); setResults({}); compileCache.current = { key: '', data: null }; }, [name]);
  useEffect(() => { if (name) saveBench(name, bench); }, [name, bench]);

  const params = useMemo(() => ctorParamsOf(source), [source]);
  const buildValues = useMemo(() => {
    const out = {};
    params.forEach((p, i) => { out[p.name] = ctorText((compiled?.constructor_args || [])[i]); });
    return out;
  }, [params, compiled]);
  const current = useMemo(() => (compiled ? startState(compiled) : {}), [compiled]);

  if (!contract) {
    return (
      <details className="build-fold mt-5" data-testid="test-bench-fold">
        <summary className="build-fold-summary">
          <span className="min-w-0">
            <span className="build-fold-title">Test spend paths</span>
            <span className="build-fold-note">Run your entries on the Kaspa engine before you deploy.</span>
          </span>
          <ChevronDown size={16} className="build-fold-chevron" aria-hidden="true" />
        </summary>
        <div className="build-fold-body">
          <p className="tb-note" data-testid="test-bench-empty">Compile a SilverScript covenant first. Then write tests for any entry here and run them on the engine. Nothing is signed by your wallet and nothing is sent.</p>
        </div>
      </details>
    );
  }

  const startValues = { ...buildValues, ...Object.fromEntries(Object.entries(bench.start || {}).filter(([, v]) => String(v ?? '').trim() !== '')) };
  const update = (patch) => setBench((b) => ({ ...b, ...patch }));
  const setTest = (id, next) => update({ tests: bench.tests.map((t) => (t.id === id ? next : t)) });

  async function compiledFor() {
    const ctor = ctorArgs(params, startValues);
    const key = JSON.stringify(ctor);
    const same = JSON.stringify(compiled.constructor_args || []) === key;
    if (same) return { ctor, data: compiled };
    if (compileCache.current.key === key && compileCache.current.data) return { ctor, data: compileCache.current.data };
    const data = await benchCompile(source, ctor, { fetchImpl });
    compileCache.current = { key, data };
    return { ctor, data };
  }

  async function run(test) {
    setResults((r) => ({ ...r, [test.id]: { running: true } }));
    try {
      const { ctor, data } = await compiledFor();
      const result = await runTest(test, { source, ctor, compiled: data, fetchImpl });
      setResults((r) => ({ ...r, [test.id]: { result } }));
      return result.ok;
    } catch (e) {
      setResults((r) => ({ ...r, [test.id]: { error: String(e?.message || e) } }));
      return false;
    }
  }

  async function runAll() {
    setNote('');
    let ok = 0;
    for (const t of bench.tests) {
      if (await run(t)) ok += 1;
    }
    setNote(`${ok} of ${bench.tests.length} tests behaved as expected.`);
  }

  function addTest() {
    const first = Object.keys(contract.entries)[0] || '';
    const t = { ...newTest(first, bench.tests.length + 1), args: defaultArgs(contract.entries[first], bench.keys) };
    setFreshId(t.id);
    update({ tests: [...bench.tests, t] });
  }

  function download() {
    const blob = new Blob([exportBench(name, bench)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${name || 'covenant'}-tests.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function upload(file) {
    try {
      const next = importBench(await file.text());
      setBench(next);
      setResults({});
      setNote(`Loaded ${next.tests.length} tests.`);
    } catch (e) { setNote(String(e?.message || e)); }
  }

  return (
    <details className="build-fold mt-5" data-testid="test-bench-fold">
      <summary className="build-fold-summary">
        <span className="min-w-0">
          <span className="build-fold-title">Test spend paths</span>
          <span className="build-fold-note">{bench.tests.length ? `${bench.tests.length} tests for ${name}.` : `Write tests for ${name} and run them on the engine.`}</span>
        </span>
        <ChevronDown size={16} className="build-fold-chevron" aria-hidden="true" />
      </summary>
      <div className="build-fold-body tb">
        <p className="tb-lead">Each test spends a coin of {name} through an entry you pick, with the arguments, amount, lock time and outputs you set, and up to 7 more covenant inputs in the same transaction. The Kaspa engine runs it exactly as a node would. Nothing is signed by your wallet and nothing is sent.</p>

        <details className="tb-sub">
          <summary className="tb-sub-summary">Test keys and starting values <ChevronDown size={15} className="build-fold-chevron" aria-hidden="true" /></summary>
          <div className="tb-sub-body">
            <p className="tb-note">Test keys are public and only sign simulations. Use one wherever a key is needed, here or in a test. Never fund a covenant locked to a test key.</p>
            <div className="tb-keys">
              {bench.keys.map((k) => (
                <div key={k} className="tb-key">
                  <span className="tb-key-name">{k}</span>
                  <ChainId value={testKey(k).pubkey} kind="pubkey" label={`Test key ${k}`} />
                  {bench.keys.length > 1 ? <button type="button" className="tb-icon" aria-label={`Remove test key ${k}`} onClick={() => update({ keys: bench.keys.filter((x) => x !== k) })}><X size={15} aria-hidden="true" /></button> : null}
                </div>
              ))}
            </div>
            <form className="tb-row" onSubmit={(e) => { e.preventDefault(); try { const k = testKey(newKey).name; if (!bench.keys.includes(k) && bench.keys.length < 12) update({ keys: [...bench.keys, k] }); setNewKey(''); } catch (er) { setNote(er.message); } }}>
              <label className="tb-field tb-grow">
                <span className="tb-label">New test key name</span>
                <input className={INPUT} value={newKey} maxLength={24} placeholder="dave" autoCapitalize="none" onChange={(e) => setNewKey(e.target.value)} />
              </label>
              <button type="submit" className="covex-btn-ghost tb-btn tb-end">Add key</button>
            </form>
            {params.length ? (
              <>
                <p className="tb-note">Starting values for the tests. Empty fields use the values you compiled with in Build.</p>
                <div className="tb-grid">
                  {params.map((p) => {
                    const t = typeOf(p.type);
                    const v = bench.start?.[p.name] ?? '';
                    return (
                      <label key={p.name} className="tb-field">
                        <span className="tb-label">{p.name} <span className="tb-type">{typeText(t)}</span></span>
                        {t.kind === 'pubkey' ? (
                          <KeyPick label={p.name} value={v} keys={bench.keys} allowEmpty emptyText="Value from Build" onChange={(nv) => update({ start: { ...bench.start, [p.name]: nv } })} />
                        ) : (
                          <input className={`${INPUT} tb-mono`} value={v} placeholder={buildValues[p.name] || ''} spellCheck={false} autoCapitalize="none" onChange={(e) => update({ start: { ...bench.start, [p.name]: e.target.value } })} />
                        )}
                      </label>
                    );
                  })}
                </div>
              </>
            ) : null}
          </div>
        </details>

        <div className="tb-tests">
          {bench.tests.map((t) => (
            <TestCard key={t.id} test={t} contract={contract} keys={bench.keys} current={current} result={results[t.id]} fresh={freshId === t.id}
              onChange={(next) => setTest(t.id, next)}
              onRun={() => run(t)}
              onCopy={() => update({ tests: [...bench.tests, { ...t, id: newTest().id, name: `${t.name} copy` }] })}
              onRemove={() => update({ tests: bench.tests.filter((x) => x.id !== t.id) })} />
          ))}
          {!bench.tests.length ? <p className="tb-note">No tests yet. Add one for each way your covenant can be spent, and one for each way it must refuse.</p> : null}
        </div>

        <div className="tb-actions">
          <button type="button" className="covex-btn-ghost tb-btn" onClick={addTest} data-testid="bench-add"><Plus size={15} aria-hidden="true" /> Add a test</button>
          {bench.tests.length ? <button type="button" className="covex-btn-mint tb-btn" onClick={runAll} data-testid="bench-run-all">Run all tests</button> : null}
          {bench.tests.length ? <button type="button" className="covex-btn-ghost tb-btn" onClick={download}>Save tests to a file</button> : null}
          <button type="button" className="covex-btn-ghost tb-btn" onClick={() => fileRef.current?.click()}>Load tests from a file</button>
          <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} />
        </div>
        {note ? <p className="tb-note" role="status" data-testid="bench-note">{note}</p> : null}
      </div>
    </details>
  );
}
