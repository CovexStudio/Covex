// IdeTokens.jsx. Style > Tokens. Every CSS custom property in the project, read
// straight from the CSS files and written back in place, so the code and this panel always agree.
import { useEffect, useMemo, useState } from 'react';
import { readTokens, setToken, addToken, colorHex, withColor, lengthOf, kindOf, usesOf, cleanName } from './ideTokens.js';

function Row({ tok, path, files, onSet, onJump }) {
  const [draft, setDraft] = useState(tok.value);
  useEffect(() => { setDraft(tok.value); }, [tok.value]);
  const hex = colorHex(tok.value);
  const len = lengthOf(tok.value);
  const uses = usesOf(files, tok.name);
  const commit = (v) => { if (v.trim() && v.trim() !== tok.value) onSet(path, tok, v); };
  return (
    <li className="ide-tok-row" data-testid="ide-token">
      <div className="ide-tok-head">
        {hex ? (
          <input type="color" className="ide-tok-swatch" value={hex} aria-label={tok.name + ' color'} onChange={(e) => onSet(path, tok, withColor(tok.value, e.target.value))} />
        ) : <span className={'ide-tok-kind is-' + kindOf(tok.value)} aria-hidden="true">{{ length: 'px', number: '#', gradient: 'G', font: 'Aa', other: '{ }' }[kindOf(tok.value)] || '{ }'}</span>}
        <button type="button" className="ide-tok-name" title={'Show ' + tok.name + ' in ' + path + ', line ' + tok.line} onClick={() => onJump(path, tok)}>{tok.name}</button>
        <span className="ide-tok-uses" title="Places in your code that read this value">{uses === 0 ? 'not used yet' : uses === 1 ? 'used once' : 'used ' + uses + ' times'}</span>
      </div>
      <input
        className="ide-input ide-tok-value"
        value={draft}
        spellCheck="false"
        aria-label={tok.name + ' value'}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => commit(draft)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(draft); } else if (e.key === 'Escape') setDraft(tok.value); }}
      />
      {len ? (
        <input type="range" className="ide-tok-range" min={len.n < 0 ? -len.max : 0} max={len.max} step={len.step} value={len.n} aria-label={tok.name + ' size'} onChange={(e) => onSet(path, tok, e.target.value + len.unit)} />
      ) : null}
    </li>
  );
}

export default function IdeTokens({ files, onWrite, onJump, setToast }) {
  const cssFiles = useMemo(() => Object.keys(files || {}).filter((p) => /\.css$/i.test(p) && !files[p]?.bytes).sort((a, b) => (a === 'style.css' ? -1 : b === 'style.css' ? 1 : a.localeCompare(b))), [files]);
  const groups = useMemo(() => cssFiles.map((p) => ({ path: p, tokens: readTokens(files[p]?.text || '') })), [cssFiles, files]);
  const total = groups.reduce((n, g) => n + g.tokens.length, 0);
  const [q, setQ] = useState('');
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [into, setInto] = useState('');
  const target = cssFiles.includes(into) ? into : (cssFiles[0] || 'style.css');
  const set = (path, tok, v) => onWrite(path, setToken(files[path]?.text || '', tok, v));
  const add = () => {
    const n = cleanName(name);
    if (!n) { setToast?.('Give the token a name, for example accent.'); return; }
    if (!value.trim()) { setToast?.('Give ' + n + ' a value, for example #49eacb or 16px.'); return; }
    onWrite(target, addToken(files[target]?.text || '', n, value));
    setToast?.('Added ' + n + ' to ' + target + '. Use it anywhere with var(' + n + ').');
    setName(''); setValue('');
  };
  const f = q.trim().toLowerCase();
  return (
    <div className="ide-stack ide-tokens" data-testid="ide-tokens">
      <p className="ide-fine">Tokens are the CSS variables in your stylesheets, such as <code>--accent</code>. Change one here and every place that reads it with <code>var()</code> follows. Edits in the code show here at once.</p>
      {total > 6 ? <input className="ide-input" type="search" placeholder="Find a token" aria-label="Find a token" value={q} onChange={(e) => setQ(e.target.value)} /> : null}
      {total === 0 ? (
        <div className="ide-empty-card" data-testid="ide-tokens-empty">
          <p className="ide-empty-title">No tokens yet</p>
          <p className="ide-fine">Add your first one below, for example <code>--accent</code> with your main color. It goes into the <code>:root</code> rule of {target}, and you use it with <code>var(--accent)</code>.</p>
        </div>
      ) : groups.filter((g) => g.tokens.length).map((g) => {
        const list = g.tokens.filter((t) => !f || t.name.toLowerCase().includes(f) || t.value.toLowerCase().includes(f));
        if (!list.length) return null;
        const bySel = [];
        for (const t of list) { const k = (t.media ? t.media + ' ' : '') + t.selector; const last = bySel[bySel.length - 1]; if (last && last.k === k) last.items.push(t); else bySel.push({ k, items: [t] }); }
        return (
          <section key={g.path} className="ide-tok-file" aria-label={'Tokens in ' + g.path}>
            <p className="ide-eyebrow">{g.path}</p>
            {bySel.map((s, i) => (
              <div key={s.k + i} className="ide-tok-group">
                <p className="ide-tok-sel"><code>{s.k}</code></p>
                <ul className="ide-tok-list">{s.items.map((t) => <Row key={t.name + ':' + t.start} tok={t} path={g.path} files={files} onSet={set} onJump={onJump} />)}</ul>
              </div>
            ))}
          </section>
        );
      })}
      <form className="ide-tok-add" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <p className="ide-eyebrow">Add a token</p>
        <div className="ide-tok-add-row">
          <input className="ide-input" placeholder="Name, like accent" aria-label="Token name" value={name} onChange={(e) => setName(e.target.value)} spellCheck="false" />
          <input className="ide-input" placeholder="Value, like #49eacb" aria-label="Token value" value={value} onChange={(e) => setValue(e.target.value)} spellCheck="false" />
        </div>
        <div className="ide-row">
          {cssFiles.length > 1 ? <select className="ide-input" aria-label="CSS file" value={target} onChange={(e) => setInto(e.target.value)}>{cssFiles.map((p) => <option key={p} value={p}>{p}</option>)}</select> : null}
          <button type="submit" className="ide-btn ide-btn-mint ide-btn-sm" data-testid="ide-token-add">Add token</button>
        </div>
      </form>
    </div>
  );
}
