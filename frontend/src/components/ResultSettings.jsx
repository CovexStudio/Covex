// ResultSettings.jsx (owner t296u). The settings of Build's signature rule (the Oracle rule in Who
// signs). By default the signer signs the spend, as before. Switched to a value, several signers
// attest to a value the covenant reads: how many must agree, how close their values must be and how
// the covenant settles them, bounds, a challenge window with conflict proofs, a bond and backup
// signers, and a refund deadline. Everything is written as plain SilverScript into the editor; the
// covenant settles itself and the signers only sign. Knows no event, no data service, no format.
import { useMemo } from 'react';
import { DEFAULT_RESOLUTION, RES_LIMITS, SETTLE_RULES, checkResolution } from '../lib/resolutionRule.js';
import { describeResolution, daaWhen, daaSpan } from '../lib/resolutionWords.js';
import './resultSettings.css';

const LABEL = 'rs-label';
const INPUT = 'rs-input';

function Field({ id, label, help, children }) {
  return (
    <label className="rs-field" htmlFor={id}>
      <span className={LABEL}>{label}</span>
      {children}
      {help ? <span className="rs-help">{help}</span> : null}
    </label>
  );
}

function Num({ id, label, help, value, onChange, min, max, placeholder }) {
  return (
    <Field id={id} label={label} help={help}>
      <input id={id} className={INPUT} inputMode="numeric" spellCheck={false} autoComplete="off" value={value ?? ''} placeholder={placeholder} min={min} max={max} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

function Pick({ id, label, help, value, options, onChange }) {
  return (
    <Field id={id} label={label} help={help}>
      <select id={id} className={INPUT} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
    </Field>
  );
}

function Choice({ label, value, options, onChange }) {
  return (
    <div className="rs-field" role="group" aria-label={label}>
      <span className={LABEL}>{label}</span>
      <div className="rs-choice">
        {options.map((o) => (
          <button key={o.id} type="button" aria-pressed={value === o.id} className={`covex-btn-chip rs-chip ${value === o.id ? 'is-on' : ''}`} onClick={() => onChange(o.id)}>{o.label}</button>
        ))}
      </div>
    </div>
  );
}

const counts = (n) => Array.from({ length: n }, (_, i) => ({ id: String(i + 1), label: String(i + 1) }));

/** Rough compute budget a step needs: about 6.2 script units per script byte plus 101k per signature. */
export function budgetFor(scriptBytes, sigs) {
  return Math.ceil((6.2 * scriptBytes + 101000 * sigs + 5000) / 10000) + 1;
}

export default function ResultSettings({ value, onChange, scriptBytes = 0 }) {
  const v = { ...DEFAULT_RESOLUTION, ...(value || {}) };
  const set = (k, x) => onChange({ ...v, [k]: x });
  const setMany = (o) => onChange({ ...v, ...o });
  const checked = useMemo(() => checkResolution(v), [JSON.stringify(v)]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo(() => (checked.ok && checked.settings.attest === 'value' ? describeResolution(checked.settings) : []), [checked]);
  const n = Number(v.signers) || 1;
  const windowed = /^\d+$/.test(String(v.window || '').trim()) && Number(v.window) > 0;
  const needsBackup = windowed && (v.onConflict === 'backup' || Number(v.bondKas || 0) > 0);
  const bs = Number(v.backupSigners) || 0;
  const s = checked.ok ? checked.settings : null;
  return (
    <div className="rs" data-result-settings={v.attest}>
      <Choice
        label="What the signers sign"
        value={v.attest}
        options={[{ id: 'spend', label: 'The spend' }, { id: 'value', label: 'A value the covenant reads' }]}
        onChange={(x) => setMany(x === 'value' ? { attest: x, ...(n === 1 ? { signers: 3, needed: 2 } : {}) } : { attest: x, signers: 1, needed: 1 })}
      />
      {v.attest === 'spend' ? (
        <p className="rs-note">One fixed key signs the spend itself. For several signers, a threshold, a challenge window or a refund, pick A value the covenant reads.</p>
      ) : (
        <>
          <div className="rs-grid">
            <Pick id="rs-signers" label="Signers" value={String(n)} options={counts(RES_LIMITS.signers)} onChange={(x) => setMany({ signers: Number(x), needed: Math.min(Number(v.needed) || 1, Number(x)), conflictNeeded: Math.min(Number(v.conflictNeeded) || 1, Number(x)) })} />
            <Pick id="rs-needed" label="How many must agree" value={String(Math.min(Number(v.needed) || 1, n))} options={counts(n)} onChange={(x) => set('needed', Number(x))} />
          </div>
          <Choice
            label="Agreement"
            value={v.agree}
            options={[{ id: 'same', label: 'All sign the same value' }, { id: 'close', label: 'Values within a tolerance' }]}
            onChange={(x) => set('agree', x)}
          />
          {v.agree === 'close' ? (
            <div className="rs-grid">
              <Num id="rs-tol" label="Tolerance (basis points)" help="100 basis points is 1 percent, counted from the lowest value." value={v.toleranceBps} onChange={(x) => set('toleranceBps', x)} />
              <Pick id="rs-settle" label="Settle on" help={SETTLE_RULES.find((r) => r.id === v.settle)?.note || ''} value={v.settle} options={SETTLE_RULES} onChange={(x) => set('settle', x)} />
            </div>
          ) : null}
          <div className="rs-grid">
            <Pick id="rs-hash" label="Signed hash" value={v.hash} options={[{ id: 'blake2b', label: 'blake2b-256' }, { id: 'sha256', label: 'sha256' }]} onChange={(x) => set('hash', x)} />
            <Num id="rs-dec" label="Decimal places in the value" help="0 means whole numbers only." value={v.decimals} onChange={(x) => set('decimals', x)} />
            <Num id="rs-min" label="Lowest accepted" help="In the covenant's units. Empty for no bound." value={v.min} placeholder="none" onChange={(x) => set('min', x)} />
            <Num id="rs-max" label="Highest accepted" help="In the covenant's units. Empty for no bound." value={v.max} placeholder="none" onChange={(x) => set('max', x)} />
          </div>
          <div className="rs-grid">
            <Num id="rs-from" label="Earliest result (DAA score)" help={/^\d+$/.test(String(v.fromDaa)) && Number(v.fromDaa) > 0 ? daaWhen(v.fromDaa) : 'Empty for any time.'} value={v.fromDaa} placeholder="any time" onChange={(x) => set('fromDaa', x)} />
            <Num id="rs-window" label="Challenge window (DAA)" help={windowed ? daaSpan(v.window) : '0 makes a signed result final at once.'} value={v.window} onChange={(x) => set('window', x)} />
            <Num id="rs-refund" label="Refund if no result by (DAA score)" help={/^\d+$/.test(String(v.refundDaa)) && Number(v.refundDaa) > 0 ? daaWhen(v.refundDaa) : 'Empty for no refund deadline.'} value={v.refundDaa} placeholder="no deadline" onChange={(x) => set('refundDaa', x)} />
            <Num id="rs-fee" label="Network fee a step may take (KAS)" value={v.stepFeeKas} onChange={(x) => set('stepFeeKas', x)} />
          </div>
          {windowed ? (
            <>
              <div className="rs-grid">
                <Pick id="rs-conflict" label="Signers on another value that stop it" value={String(Math.min(Number(v.conflictNeeded) || 1, n))} options={counts(n)} onChange={(x) => set('conflictNeeded', Number(x))} />
                <Pick id="rs-then" label="Then" value={v.onConflict} options={[{ id: 'refund', label: 'Refund everyone' }, { id: 'backup', label: 'Hand it to backup signers' }]} onChange={(x) => set('onConflict', x)} />
                <Num id="rs-bond" label="Challenger bond (KAS)" help="Empty for none. A bond hands the result to backup signers." value={v.bondKas} placeholder="none" onChange={(x) => setMany({ bondKas: x, ...(Number(x || 0) > 0 && !bs ? { backupSigners: 3, backupNeeded: 2 } : {}) })} />
              </div>
              {needsBackup ? (
                <div className="rs-grid">
                  <Pick id="rs-bsigners" label="Backup signers" value={String(bs || 1)} options={counts(RES_LIMITS.backup)} onChange={(x) => setMany({ backupSigners: Number(x), backupNeeded: Math.min(Number(v.backupNeeded) || 1, Number(x)) })} />
                  <Pick id="rs-bneeded" label="Backup signers who must agree" value={String(Math.min(Number(v.backupNeeded) || 1, bs || 1))} options={counts(bs || 1)} onChange={(x) => set('backupNeeded', Number(x))} />
                </div>
              ) : null}
            </>
          ) : null}
          {!checked.ok ? <p className="rs-error" role="alert">{checked.error}</p> : null}
          {rows.length ? (
            <div className="rs-summary" aria-label="What the covenant will do">
              <p className="rs-summary-title">What the covenant will do</p>
              <dl>
                {rows.map((r) => <div key={r.label} className="rs-row"><dt>{r.label}</dt><dd>{r.text}</dd></div>)}
              </dl>
            </div>
          ) : null}
          {s ? (
            <p className="rs-note">
              Fill each key under the editor: res_signer_1 to res_signer_{s.signers}{s.backupSigners ? `, res_backup_1 to res_backup_${s.backupSigners}` : ''}{s.bond > 0n ? ', res_bond_to' : ''}, and res_prefix and res_suffix, the bytes the signers put before and after the value. Write your own payout entries with res_final() and your refunds with res_refunding().
              {scriptBytes ? ` At ${scriptBytes.toLocaleString('en-US')} bytes, posting needs a compute budget of about ${budgetFor(scriptBytes, s.needed)} and finalizing or refunding about ${budgetFor(scriptBytes, 0)}.` : ''}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
