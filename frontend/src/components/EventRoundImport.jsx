import { useEffect, useId, useRef, useState } from 'react';
import { eventUtc, priceTextE8 } from '../lib/eventNumbers.js';
import { ROUND_BYTES, readPublicRound, verifyEventRound } from '../lib/eventRound.js';
import { eventStepBody, stepNeedsFeeCoin } from '../lib/eventSteps.js';
import { kasText } from '../lib/covenantGames.js';
import './eventRoundImport.css';

const utc = value => eventUtc(value) || 'Unix time ' + value;

function effect(kind, cv, next) {
  if (kind === 'price_event') {
    return (next.prop_side === 0 ? 'At or above $' : 'Below $') + priceTextE8(cv.threshold_e8, 2);
  }
  if (kind === 'pool_event') {
    const [a, b, c] = [cv.t1_e8, cv.t2_e8, cv.t3_e8].map(n => '$' + priceTextE8(n, 2));
    return ['Below ' + a, a + ' to below ' + b, b + ' to below ' + c, c + ' or higher'][next.prop_side];
  }
  const scale = kind === 'guess_cent' ? 1000000 : 10000;
  return 'Reference price $' + priceTextE8(next.settled * scale, kind === 'guess_cent' ? 2 : 4);
}

// Keep only verified public fields during review. No wallet access, storage,
// network request or transaction construction is needed to read the file.
export default function EventRoundImport({ kind, row, entry, daa, busy, onPrepare }) {
  const hint = useId();
  const field = useRef(null);
  const heading = useRef(null);
  const [reading, setReading] = useState(false);
  const [review, setReview] = useState(null);
  const [error, setError] = useState('');
  const blocked = busy || reading;
  useEffect(() => {
    if (review) heading.current?.focus();
  }, [review]);
  const verify = text => {
    try {
      const result = verifyEventRound(kind, row, readPublicRound(text), daa);
      const body = eventStepBody(kind, row, entry, { round: result.round });
      const fee = Number(row.current_coin.value_sompi) - body.successor_value_sompi;
      setReview({ ...result, fee, result: effect(kind, row.ctor_values, body.next_state) });
      setError('');
    } catch (e) {
      setError(e.message);
    }
  };
  const loadFile = async e => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    field.current.value = '';
    if (file.size > ROUND_BYTES) { setError('Choose a public round JSON file up to 4 KiB.'); return; }
    setReading(true);
    try {
      verify(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
    } catch {
      setError('Could not read the file. Choose a UTF-8 JSON file or paste the round.');
    } finally { setReading(false); }
  };
  return (
    <details className="cg-import-round">
      <summary>Import a signed round</summary>
      {!review ? (
        <div className="cg-round-body">
          <p id={hint}>Use one public KAS-USD round with its exact message and signature. Verification runs locally. Never include wallet details.</p>
          <label>Choose a JSON file (up to 4 KiB)
            <input type="file" accept=".json,application/json" disabled={blocked} onChange={loadFile} aria-describedby={hint} />
          </label>
          <label>Or paste the round JSON
            <textarea className="cg-input" ref={field} disabled={blocked} rows={4} autoComplete="off" autoCorrect="off" spellCheck={false}
              placeholder="Signed round JSON" aria-describedby={hint} onChange={() => setError('')} />
          </label>
          {error && <p role="alert">{error}</p>}
          <button type="button" className="cg-btn cg-btn-ghost" disabled={blocked}
            onClick={() => { const text = field.current.value; field.current.value = ''; verify(text); }}>
            {reading ? 'Reading file' : 'Verify pasted round'}
          </button>
        </div>
      ) : (
        <div key="review" className="cg-round-body">
          <strong tabIndex={-1} ref={heading} role="status">Signature verified for round {review.number}</strong>
          <dl>
            <dt>KAS-USD</dt><dd>${priceTextE8(review.price, 2)}</dd>
            <dt>Observed</dt><dd>{utc(review.ts)}</dd>
            <dt>Window</dt><dd>{utc(review.start)} to {utc(review.end)}</dd>
            <dt>{review.replaces ? 'Replacement' : entry === 'attest' ? 'Observation' : 'Proposal'}</dt><dd>{review.result}</dd>
            <dt>Event key</dt><dd><code>{review.key}</code></dd>
          </dl>
          <details>
            <summary>Signed message and signature</summary>
            <code>{review.round.message}</code>
            <code>{review.round.signature}</code>
          </details>
          <p>This observation does not finalize the event. {stepNeedsFeeCoin(kind, entry, row)
            ? 'Your wallet will ask you to approve a fee input.'
            : 'The event pays ' + kasText(review.fee) + ' for the network fee.'} Review the transaction before you send it.</p>
          <button type="button" className="cg-btn cg-btn-solid" disabled={busy} onClick={() => onPrepare(review.round)}>Prepare transaction</button>
          <button type="button" className="cg-btn cg-btn-ghost" disabled={busy} onClick={() => { setReview(null); requestAnimationFrame(() => field.current?.focus()); }}>Clear round</button>
        </div>
      )}
    </details>
  );
}
