// CtorValueField.jsx (buildform stream, gap G1). A field for one constructor value of any type:
// a plain box for a number, text or bytes, true or false for a bool, one row per item for a list
// (nested, fixed length or any length) and one group per struct. Values stay plain data (text, list,
// object) and ctorValues.js encodes them for the compiler, so this file only draws.
import { blankValue, describeShape, isComposite } from '../lib/ctorValues.js';
import './ctorValueField.css';

const MAX_ITEMS = 256;

function typeText(shape) {
  switch (shape?.k) {
    case 'bytes': return shape.of === 'byte' ? `byte[${shape.len ?? ''}]` : shape.of;
    case 'array': return `${typeText(shape.of)}[${shape.len ?? shape.sizeName ?? ''}]`;
    case 'struct': return shape.name;
    case 'unknown': return shape.type;
    default: return shape?.k || '';
  }
}

function Scalar({ shape, value, onChange, id, label, testId, walletXonly, compact }) {
  const keyShaped = shape.k === 'bytes' && (shape.of === 'pubkey' || (shape.of === 'byte' && shape.len === 32));
  if (shape.k === 'bool') {
    return (
      <select id={id} className="cv-input" aria-label={label} data-testid={testId} value={/^(true|1)$/i.test(String(value ?? '')) ? 'true' : 'false'} onChange={(e) => onChange(e.target.value)}>
        <option value="true">true</option>
        <option value="false">false</option>
      </select>
    );
  }
  const numeric = shape.k === 'int' || shape.k === 'temporal' || shape.k === 'byte';
  return (
    <div className="cv-scalar">
      <input
        id={id}
        className={`cv-input${shape.k === 'bytes' ? ' cv-mono' : ''}`}
        aria-label={label}
        data-testid={testId}
        type="text"
        inputMode={numeric ? 'numeric' : 'text'}
        spellCheck={false}
        autoComplete="off"
        value={typeof value === 'string' || typeof value === 'number' ? String(value) : ''}
        placeholder={shape.k === 'bytes' ? 'hex characters' : typeText(shape)}
        onChange={(e) => onChange(e.target.value)}
      />
      {keyShaped && !compact ? (
        <button
          type="button"
          className="cv-btn cv-btn-quiet"
          data-testid={testId ? `${testId}-use-wallet` : undefined}
          onClick={() => { if (walletXonly) onChange(walletXonly); else window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer')); }}
        >
          {walletXonly ? 'Use my Covex Wallet key' : 'Connect Covex Wallet to use its key'}
        </button>
      ) : null}
    </div>
  );
}

/** One value of any shape. `path` names it in labels ("keys item 2"); `testId` prefixes test ids. */
export function CtorValueEditor({ shape, value, onChange, path, id, testId, walletXonly = '' }) {
  if (!shape || shape.k === 'unknown') {
    return <p className="cv-note">{describeShape(shape)}</p>;
  }
  if (shape.k === 'array') {
    const list = Array.isArray(value) ? value : (shape.len !== null ? blankValue(shape) : []);
    const fixed = shape.len !== null;
    const set = (i, v) => { const next = list.slice(); next[i] = v; onChange(next); };
    const remove = (i) => onChange(list.filter((_, j) => j !== i));
    const add = () => onChange([...list, blankValue(shape.of)]);
    return (
      <div className="cv-list" role="group" aria-label={`${path}, ${fixed ? `${shape.len} items` : `${list.length} items`}`} data-testid={testId ? `${testId}-list` : undefined}>
        {list.map((item, i) => {
          const itemPath = `${path} item ${i + 1}`;
          const itemId = `${id}-${i}`;
          return (
            <div className={`cv-row${isComposite(shape.of) ? ' cv-row-wide' : ''}`} key={i}>
              <div className="cv-row-head">
                <label className="cv-row-label" htmlFor={isComposite(shape.of) ? undefined : itemId}>Item {i + 1}</label>
                {!fixed ? <button type="button" className="cv-btn cv-btn-quiet cv-btn-small" aria-label={`Remove ${itemPath}`} onClick={() => remove(i)}>Remove</button> : null}
              </div>
              <CtorValueEditor shape={shape.of} value={item} onChange={(v) => set(i, v)} path={itemPath} id={itemId} testId={testId ? `${testId}-${i}` : undefined} walletXonly={walletXonly} />
            </div>
          );
        })}
        {!fixed ? (
          <button type="button" className="cv-btn" data-testid={testId ? `${testId}-add` : undefined} disabled={list.length >= MAX_ITEMS} onClick={add}>
            Add an item
          </button>
        ) : null}
        {!fixed && list.length === 0 ? <p className="cv-note">No items yet. An empty list is a valid value.</p> : null}
      </div>
    );
  }
  if (shape.k === 'struct') {
    const obj = value && typeof value === 'object' && !Array.isArray(value) ? value : blankValue(shape);
    return (
      <div className="cv-struct" role="group" aria-label={`${path}, ${shape.name}`}>
        {shape.fields.map((f) => {
          const fid = `${id}-${f.name}`;
          return (
            <div className={`cv-row${isComposite(f.shape) ? ' cv-row-wide' : ''}`} key={f.name}>
              <label className="cv-row-label" htmlFor={isComposite(f.shape) ? undefined : fid}>
                <span className="cv-name">{f.name}</span> <span className="cv-type">{typeText(f.shape)}</span>
              </label>
              <CtorValueEditor shape={f.shape} value={obj[f.name]} onChange={(v) => onChange({ ...obj, [f.name]: v })} path={`${path}.${f.name}`} id={fid} testId={testId ? `${testId}-${f.name}` : undefined} walletXonly={walletXonly} />
            </div>
          );
        })}
      </div>
    );
  }
  return <Scalar shape={shape} value={value} onChange={onChange} id={id} label={`Constructor value ${path}, ${typeText(shape)}`} testId={testId} walletXonly={walletXonly} />;
}

/** A whole constructor parameter: its name and type, the editor, and the hint or the problem. */
export default function CtorValueField({ param, shape, value, error, onChange, walletXonly = '', testPrefix = 'ctor' }) {
  const id = `${testPrefix}-${param.name}`;
  return (
    <div className={`cv-field${isComposite(shape) ? ' cv-wide' : ''}`} data-testid={`${id}-field`}>
      <div className="cv-label">
        {isComposite(shape) ? <span className="cv-name">{param.name}</span> : <label htmlFor={id} className="cv-name">{param.name}</label>}
        <span className="cv-type">{param.type}</span>
      </div>
      <CtorValueEditor shape={shape} value={value} onChange={onChange} path={param.name} id={id} testId={id} walletXonly={walletXonly} />
      <div className={`cv-hint${error ? ' cv-hint-bad' : ''}`} role={error ? 'alert' : undefined}>{error || describeShape(shape)}</div>
    </div>
  );
}
