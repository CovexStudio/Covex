import { useState } from 'react';
import { checkArgValue, typeLabel, parseArgType } from '../../lib/entryArgs.js';

const TEST_KEYS = ['alice', 'bob', 'carol'];

function textToHex(t) {
  return Array.from(new TextEncoder().encode(String(t || ''))).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function HexField({ id, value, onChange, len, placeholder, myKey, label }) {
  const [asText, setAsText] = useState(false);
  const [text, setText] = useState('');
  const hex = String(value ?? '');
  const n = hex.replace(/^0x/, '').length / 2;
  return (
    <div className="ide-arg-hex">
      {asText ? (
        <input id={id} className="ide-input ide-mono" value={text} placeholder="Type text, it is written as bytes" onChange={(e) => { setText(e.target.value); onChange(textToHex(e.target.value)); }} aria-label={label + ' as text'} />
      ) : (
        <input id={id} className="ide-input ide-mono" value={hex} spellCheck="false" autoComplete="off" placeholder={placeholder || (len ? len * 2 + ' hex characters' : 'Hex bytes')} onChange={(e) => onChange(e.target.value.trim().toLowerCase())} aria-label={label} />
      )}
      <div className="ide-arg-tools">
        <span className={'ide-arg-count' + (len && n !== len && hex ? ' is-off' : '')}>{len ? Math.floor(n) + ' of ' + len + ' bytes' : Math.floor(n) + ' bytes'}</span>
        {!len ? <button type="button" className="ide-chip" aria-pressed={asText} onClick={() => setAsText((v) => !v)}>{asText ? 'Hex' : 'Text'}</button> : null}
        {myKey ? <button type="button" className="ide-chip" onClick={() => onChange(myKey)}>My key</button> : null}
      </div>
    </div>
  );
}

export function ArgField({ param, value, onChange, stateFields = [], myKey = '', testMode = false, idBase = 'arg' }) {
  const t = param.parsed || parseArgType(param.text);
  const id = idBase + '-' + param.name;
  const ck = value === undefined || value === '' ? null : checkArgValue(t, value, stateFields);
  const head = (
    <span className="ide-arg-head">
      <span className="ide-arg-name">{param.name}</span>
      <span className="ide-arg-type">{typeLabel(param.text)}</span>
    </span>
  );
  let body;
  if (t.kind === 'sig') {
    body = testMode ? (
      <div className="ide-seg" role="radiogroup" aria-label={param.name + ' test key'}>
        {TEST_KEYS.map((k) => <button key={k} type="button" role="radio" aria-checked={value === 'key:' + k} className={'ide-seg-btn' + (value === 'key:' + k ? ' is-on' : '')} onClick={() => onChange('key:' + k)}>Test key {k}</button>)}
      </div>
    ) : <p className="ide-arg-wallet"><span className="ide-dot-mint" aria-hidden="true" />Covex Wallet signs this when you send.</p>;
  } else if (t.kind === 'bool') {
    body = (
      <div className="ide-seg" role="radiogroup" aria-label={param.name}>
        {[['true', 'Yes'], ['false', 'No']].map(([v, l]) => <button key={v} type="button" role="radio" aria-checked={value === v} className={'ide-seg-btn' + (value === v ? ' is-on' : '')} onClick={() => onChange(v)}>{l}</button>)}
      </div>
    );
  } else if (t.kind === 'int') {
    body = (
      <div className="ide-arg-int">
        <input id={id} className="ide-input ide-mono" inputMode="numeric" value={value ?? ''} placeholder="0" onChange={(e) => onChange(e.target.value.replace(/[^0-9-]/g, ''))} aria-label={param.name} />
        <button type="button" className="ide-chip" aria-label={'Lower ' + param.name} onClick={() => onChange(String((BigInt(/^-?\d+$/.test(String(value)) ? value : '0')) - 1n))}>-1</button>
        <button type="button" className="ide-chip" aria-label={'Raise ' + param.name} onClick={() => onChange(String((BigInt(/^-?\d+$/.test(String(value)) ? value : '0')) + 1n))}>+1</button>
      </div>
    );
  } else if (t.kind === 'pubkey') {
    body = testMode ? (
      <div className="ide-stack ide-gap-s">
        <HexField id={id} value={value} onChange={onChange} len={32} myKey={myKey} label={param.name} />
        <div className="ide-row">{TEST_KEYS.map((k) => <button key={k} type="button" className="ide-chip" onClick={() => onChange('key:' + k)}>Test key {k}</button>)}</div>
      </div>
    ) : <HexField id={id} value={value} onChange={onChange} len={32} myKey={myKey} label={param.name} />;
  } else if (t.kind === 'datasig') {
    body = <HexField id={id} value={value} onChange={onChange} len={64} label={param.name} />;
  } else if (t.kind === 'fixed_bytes') {
    body = <HexField id={id} value={value} onChange={onChange} len={t.len} label={param.name} />;
  } else if (t.kind === 'bytes') {
    body = <HexField id={id} value={value} onChange={onChange} label={param.name} />;
  } else if (t.kind === 'array') {
    const rows = Array.isArray(value) ? value : (t.len ? Array.from({ length: t.len }, () => '') : []);
    const itemParam = (i) => ({ name: param.name + ' ' + (i + 1), text: '', parsed: t.item, label: '' });
    body = (
      <div className="ide-arg-list">
        {rows.map((r, i) => (
          <div key={i} className="ide-arg-row">
            <ArgField param={itemParam(i)} value={r} onChange={(v) => { const next = [...rows]; next[i] = v; onChange(next); }} stateFields={stateFields} myKey={myKey} testMode={testMode} idBase={id + '-' + i} />
            {!t.len ? <button type="button" className="ide-chip" aria-label={'Remove item ' + (i + 1)} onClick={() => onChange(rows.filter((_, k) => k !== i))}>Remove</button> : null}
          </div>
        ))}
        {!t.len ? <button type="button" className="ide-btn ide-btn-sm" onClick={() => onChange([...rows, ''])}>Add an item</button> : null}
      </div>
    );
  } else if (t.kind === 'state') {
    const v = value && typeof value === 'object' ? value : {};
    body = stateFields.length ? (
      <div className="ide-arg-list">
        {stateFields.map((f) => (
          <ArgField key={f.name} param={{ name: f.name, text: f.type, parsed: null, label: '' }} value={v[f.name]} onChange={(x) => onChange({ ...v, [f.name]: x })} stateFields={[]} myKey={myKey} testMode={testMode} idBase={id} />
        ))}
      </div>
    ) : <HexField id={id} value={value} onChange={onChange} label={param.name} />;
  } else {
    body = <input id={id} className="ide-input" value={value ?? ''} onChange={(e) => onChange(e.target.value)} aria-label={param.name} />;
  }
  return (
    <div className="ide-arg" data-kind={t.kind}>
      {param.name ? <label className="ide-arg-label" htmlFor={id}>{head}</label> : null}
      {body}
      {ck && !ck.ok && !(testMode && String(value).startsWith('key:')) ? <p className="ide-arg-err" role="alert">{ck.reason}</p> : null}
    </div>
  );
}
