// A creator secret and its commit, for a constructor value (grokbot3 CS-30 R3). The secret stays in
// this browser and in a file the creator saves; only the commit goes into the covenant.
import { useState } from 'react';
import { makeSecret, secretBytes, commitOf, keepSecret, toHex } from '../lib/platform/secretCommit.js';
import './secretCommit.css';

export default function SecretCommit({ params = [], onApply }) {
  const [open, setOpen] = useState(false);
  const [secret, setSecret] = useState('');
  const [as, setAs] = useState('hex');
  const [alg, setAlg] = useState('blake2b');
  const [size, setSize] = useState(32);
  const [label, setLabel] = useState('');
  const [msg, setMsg] = useState('');
  const byteParams = params.filter((p) => /byte/i.test(String(p.type?.kind || p.type || '')) || /^byte\[/.test(String(p.type_name || p.typeName || '')));
  const targets = byteParams.length ? byteParams : params;
  const [target, setTarget] = useState('');
  let commit = ''; let err = '';
  if (secret) { try { commit = commitOf(secretBytes(secret, as), alg); } catch (e) { err = e.message; } }
  const copy = (t, what) => navigator.clipboard?.writeText(t).then(() => setMsg(`Copied the ${what}.`)).catch(() => {});
  const save = () => {
    const bytes = secretBytes(secret, as);
    keepSecret({ secret: as === 'hex' ? toHex(bytes) : secret, commit, alg, label }, globalThis.localStorage);
    const text = `Covex creator secret${label ? ` (${label})` : ''}\nsecret ${as === 'hex' ? toHex(bytes) : secret}\nwritten as ${as}\ncommit ${alg} ${commit}\n`;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a'); a.href = url; a.download = `secret-${commit.slice(0, 8)}.txt`; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000);
    setMsg('Saved the file and kept the secret in this browser.');
  };
  const pick = target || targets[0]?.name || '';
  return (
    <div className="sc-box" data-testid="secret-commit">
      <button type="button" className="sc-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>Make a secret and its commit</button>
      {open ? (
        <div className="sc-body">
          <p className="sc-fine">The covenant gets only the commit. Keep the secret to reveal it later. Covex never receives it.</p>
          <div className="sc-row">
            <label className="sc-field"><span>Bytes</span><input className="sc-input sc-num" type="number" min={1} max={64} value={size} onChange={(e) => setSize(Number(e.target.value) || 32)} /></label>
            <button type="button" className="sc-btn" onClick={() => { try { setSecret(makeSecret(Math.min(64, Math.max(1, size)))); setAs('hex'); setMsg(''); } catch (e) { setMsg(e.message); } }}>Make a random secret</button>
          </div>
          <label className="sc-field"><span>Secret</span><input className="sc-input sc-mono" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="Or write your own" spellCheck={false} autoComplete="off" /></label>
          <div className="sc-row">
            <label className="sc-field"><span>Written as</span><select className="sc-input" value={as} onChange={(e) => setAs(e.target.value)}><option value="hex">Hex bytes</option><option value="text">Text</option></select></label>
            <label className="sc-field"><span>Hash</span><select className="sc-input" value={alg} onChange={(e) => setAlg(e.target.value)}><option value="blake2b">blake2b (32 bytes)</option><option value="sha256">sha256</option></select></label>
          </div>
          {err ? <p className="sc-err" role="alert">{err}</p> : null}
          {commit ? (
            <>
              <div className="sc-out"><span>Commit</span><code className="sc-mono" title={commit}>{commit.slice(0, 14)}…{commit.slice(-10)}</code><button type="button" className="sc-btn sc-btn-sm" onClick={() => copy(commit, 'commit')}>Copy</button></div>
              {targets.length && onApply ? (
                <div className="sc-row">
                  <select className="sc-input" aria-label="Constructor value" value={pick} onChange={(e) => setTarget(e.target.value)}>{targets.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}</select>
                  <button type="button" className="sc-btn" onClick={() => { onApply({ [pick]: commit }); setMsg(`Put the commit in ${pick}.`); }}>Use the commit</button>
                </div>
              ) : null}
              <div className="sc-row">
                <label className="sc-field"><span>Name it</span><input className="sc-input" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="For your own notes" /></label>
                <button type="button" className="sc-btn" onClick={save}>Save the secret</button>
              </div>
            </>
          ) : null}
          {msg ? <p className="sc-fine" role="status">{msg}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
