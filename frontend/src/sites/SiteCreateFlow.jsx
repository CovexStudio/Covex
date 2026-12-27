// SiteCreateFlow.jsx - Studio Create inside each covenant site, as a guided step flow
//. The server builds the covenant from these values, the Covex Wallet
// shows and signs the funding, the engine gate replays it (check only), then Send. Limits come
// from GET /games/kinds and the contract rules; nothing here decides anything.
import { useEffect, useId, useMemo, useState } from 'react';
import { apiUrl } from '../lib/apiBase';
import { useWallet } from '../components/WalletContext';
import { schnorrXonlyHexFromAddress } from '../lib/multiparty/kaspaAddress.js';
import { createBody, EVENT_SEED_UNITS, feePercent, kasText, shortId, GUESS_PIPS_GAS_SOMPI } from '../lib/covenantGames.js';
import { ChainId } from '../components/ChainId.jsx';
import { eventFeeBps } from './siteKinds.js';
import { newCommitPair, saveCommitSecret } from '../lib/commitReveal.js';
import { CreateSign } from '../components/GamePlay.jsx';
import {
  EVENT_KIND_SET, GAME_KIND_SET, TIME_PRESETS, createFormFor, createSteps, defaultForm, durationText,
  feeChoices, feeRangeText, fundText, minAmountSompi, stepError, timeKindOf, timeLimits,
} from './siteKinds.js';

const EVENT_SEED_SOMPI = EVENT_SEED_UNITS * 1000000;

function Choice({ on, children, onClick, label }) {
  return (
    <button type="button" role="radio" aria-checked={on} aria-label={label} className={`cs-choice${on ? ' cs-choice-on' : ''}`} onClick={onClick}>{children}</button>
  );
}

export function openWallet() {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer'));
}

/** v8: the event a page creates games in (?event=<listing id>); the house event when absent. */
export function eventIdFromLocation() {
  if (typeof window === 'undefined') return '';
  const v = String(new URLSearchParams(window.location.search).get('event') || '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(v) ? v : '';
}

export default function SiteCreateFlow({ kind, game, kindsRow: kindsRowIn, daa }) {
  const uid = useId();
  const listingId = eventIdFromLocation();
  const [listing, setListing] = useState(null);
  useEffect(() => {
    if (!listingId) return undefined;
    let live = true;
    fetch(apiUrl('/events/listings'), { headers: { accept: 'application/json' } }).then((r) => r.json()).then((b) => {
      if (live) setListing((b?.listings || []).find((l) => l.listing_id_hex === listingId) || false);
    }).catch(() => { if (live) setListing(false); });
    return () => { live = false; };
  }, [listingId]);
  // A creator's event: its fee (locked at publish) replaces the house event fee everywhere here.
  const kindsRow = listing && Number.isInteger(listing.fee_bps)
    ? { ...(kindsRowIn || {}), fee: { ...((kindsRowIn && kindsRowIn.fee) || {}), fixed_bps: listing.fee_bps, default_bps: listing.fee_bps } }
    : kindsRowIn;
  const { address } = useWallet();
  const creator = useMemo(() => { try { return address ? schnorrXonlyHexFromAddress(address) : ''; } catch { return ''; } }, [address]);
  const steps = createSteps(kind);
  const [i, setI] = useState(0);
  const [form, setForm] = useState(() => defaultForm(kind));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [built, setBuilt] = useState(null);
  const pipsTpl = kind === 'guess_cent' ? (game?.tables || []).find((t) => t.kind === 'guess_pips' && t.create?.open !== false) : null;
  const createKind = pipsTpl ? 'guess_pips' : kind;
  const tplIn = (game?.tables || []).find((t) => t.kind === createKind) || game?.tables?.[0];
  const tpl = listing && tplIn ? { ...tplIn, fee: kindsRow?.fee || tplIn.fee } : tplIn;
  const needsCommit = Array.isArray(tpl?.state_fields) && tpl.state_fields.includes('commit');
  const tic = game?.tables?.find((t) => t.kind === 'tic_match');
  const set = (k, v) => { setForm((f) => ({ ...f, [k]: v })); setBuilt(null); setErr(''); };
  const step = steps[i][0];
  const tk = timeKindOf(createKind);
  const [lo, hi] = timeLimits(createKind, kindsRow);
  const fees = feeChoices(createKind, kindsRow?.fee);
  const next = () => {
    const e = stepError(createKind, step, form, { kindsRow });
    if (e) { setErr(e); return; }
    setErr('');
    setI((n) => Math.min(steps.length - 1, n + 1));
  };
  const back = () => { setErr(''); setI((n) => Math.max(0, n - 1)); };
  const build = async () => {
    setErr('');
    setBuilt(null);
    for (const [s] of steps.slice(0, -1)) {
      const e = stepError(createKind, s, form, { kindsRow });
      if (e) { setErr(e); return; }
    }
    let heir = String(form.heirPk || '').trim();
    if (heir.startsWith('kaspa:')) {
      try { heir = schnorrXonlyHexFromAddress(heir); } catch { setErr('The heir address is not a schnorr Kaspa address.'); return; }
    }
    const pair = needsCommit ? newCommitPair() : null;
    const b = createBody(createKind, createFormFor(createKind, { ...form, feePercent: String(eventFeeBps(kindsRow?.fee ?? tpl?.fee) / 100), heirPk: heir.toLowerCase() }), { daa, creator, feeOwner: tic?.fee_owner_pk || '', commitHex: pair?.commitHex || '' });
    if (b.error) { setErr(b.error); return; }
    if (pair) saveCommitSecret({ commitHex: pair.commitHex, secretHex: pair.secretHex, kind: createKind });
    setBusy(true);
    try {
      const res = await fetch(apiUrl(b.path || `/events/templates/${createKind}/prepare-create`), {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ ...(b.gamesBody || b.body), ...(listingId ? { listing_id_hex: listingId } : {}) }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.success) throw new Error(body?.error || 'The server did not build this covenant.');
      setBuilt({ ...body, commitHex: pair?.commitHex || '', requestBody: b.gamesBody || b.body, requestPath: b.path || '', stakeSompi: body.genesis_value_sompi || b.stakeSompi || (EVENT_KIND_SET.has(createKind) ? EVENT_SEED_SOMPI : 0) });
    } catch (e) {
      setErr(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  };
  const review = [
    ...(kind === 'price_event' ? [['Line', `$${form.lineUsd} (at it or higher, or below)`]] : []),
    ...(kind === 'pool_event' ? [['Ranges', `below $${form.p1Usd}, $${form.p1Usd} to $${form.p2Usd}, $${form.p2Usd} to $${form.p3Usd}, $${form.p3Usd} or more`]] : []),
    ...(createKind === 'guess_pips' ? [['Fixed deposit per guess', `${form.stakeKas} KAS`], ['Starting seed pool', `${form.initPoolKas} KAS`]] : []),
    ...(kind === 'tic_match' || GAME_KIND_SET.has(kind) ? [[kind === 'dead_switch' ? 'Locked' : 'Deposit each', `${form.amountKas} KAS`]] : []),
    ...(kind === 'dead_switch' ? [['Heir', <ChainId key="heir" value={form.heirPk} kind="address" />]] : []),
    [tk === 'interval' ? 'Check-in interval' : tk === 'move' ? 'Move window' : kind === 'tic_match' ? 'Join window' : 'Closes in', `${Number(form.closeInDaa).toLocaleString('en-US')} DAA, about ${durationText(form.closeInDaa)}`],
    ['Event fee', `${feePercent(eventFeeBps(kindsRow?.fee ?? tpl?.fee))}, set by the event creator`],
    ['Your wallet funds', fundText(createKind, form, kindsRow)],
  ];
  return (
    <div className="cs-create" data-create-kind={kind}>
      <ol className="cs-stepper" aria-label="Create steps">
        {steps.map(([id, label], k) => (
          <li key={id} className={`cs-step${k === i ? ' cs-step-on' : ''}${k < i ? ' cs-step-done' : ''}`} aria-current={k === i ? 'step' : undefined}>
            <button type="button" onClick={() => { if (k < i) { setErr(''); setI(k); } }} disabled={k > i} aria-label={`Step ${k + 1}: ${label}`}>
              <span className="cs-step-n">{k < i ? '✓' : k + 1}</span>
              <span className="cs-step-label">{label}</span>
            </button>
          </li>
        ))}
      </ol>
      <div className="cs-create-body" key={step}>
        {step === 'setup' ? (
          <div className="cs-fields">
            {kind === 'price_event' ? (
              <label className="cs-field" htmlFor={`${uid}-line`}>
                <span className="cs-field-label">Price line, KAS in USD</span>
                <input id={`${uid}-line`} className="cs-input cs-input-big" inputMode="decimal" value={form.lineUsd} onChange={(e) => set('lineUsd', e.target.value)} />
                <span className="cs-field-hint">Depositors pick "at the line or higher" or "below the line" for the first signed price round after the close.</span>
              </label>
            ) : null}
            {kind === 'pool_event' ? (
              <fieldset className="cs-field">
                <legend className="cs-field-label">Three prices in USD, lowest first</legend>
                <div className="cs-row3">
                  {['p1Usd', 'p2Usd', 'p3Usd'].map((k, n) => (
                    <input key={k} aria-label={`Price ${n + 1}`} className="cs-input cs-input-big" inputMode="decimal" value={form[k]} onChange={(e) => set(k, e.target.value)} />
                  ))}
                </div>
                <span className="cs-field-hint">They make four pools: below the first, first to second, second to third, and the third or more.</span>
              </fieldset>
            ) : null}
            {createKind === 'guess_pips' ? (
              <>
                <label className="cs-field" htmlFor={`${uid}-gstake`}>
                  <span className="cs-field-label">Fixed deposit per guess, KAS (1 to 100,000)</span>
                  <input id={`${uid}-gstake`} className="cs-input cs-input-big" inputMode="decimal" value={form.stakeKas} onChange={(e) => set('stakeKas', e.target.value)} />
                  <span className="cs-field-hint">Everyone who enters this pool puts in this exact deposit (in steps of 0.01 KAS) and guesses to $0.0001 USD. This deposit plus the starting pool must come to at least 5 KAS, so the payout fee coin is big enough for the Kaspa network.</span>
                </label>
                <label className="cs-field" htmlFor={`${uid}-gseed`}>
                  <span className="cs-field-label">Starting seed pool, KAS (0.01 to 100,000)</span>
                  <input id={`${uid}-gseed`} className="cs-input" inputMode="decimal" value={form.initPoolKas} onChange={(e) => set('initPoolKas', e.target.value)} />
                  <span className="cs-field-hint">Your wallet also adds a {kasText(GUESS_PIPS_GAS_SOMPI)} step reserve so keyless close, propose and settle steps can pay fees. Returned if nobody guesses.</span>
                </label>
              </>
            ) : kind === 'guess_cent' ? (
              <div className="cs-note">
                <p className="cs-note-title">Nearest cent opens with a {kasText(EVENT_SEED_SOMPI)} starting pool</p>
                <p>Entrants guess the KAS price to the cent. The script fixes the starting pool at {EVENT_SEED_UNITS} units of {kasText(1000000)}, and the creator takes it back if nobody guesses.</p>
              </div>
            ) : null}
            {kind === 'tic_match' || GAME_KIND_SET.has(kind) ? (
              <label className="cs-field" htmlFor={`${uid}-amt`}>
                <span className="cs-field-label">{kind === 'dead_switch' ? 'Amount to lock, KAS' : 'Deposit per player, KAS'}</span>
                <input id={`${uid}-amt`} className="cs-input cs-input-big" inputMode="decimal" value={form.amountKas} onChange={(e) => set('amountKas', e.target.value)} />
                <span className="cs-field-hint">
                  {kind === 'dead_switch' ? `20.1 to 1,000,000 KAS: 20 KAS stays in the switch and 0.1 KAS pays the check-in fees.`
                    : kind === 'tic_match' ? '1 to 100,000 KAS in steps of 0.01. The second player joins with the same amount. First mover is drawn on chain when revealed.'
                    : `10 to 1,000,000 KAS. Your wallet adds 0.1 KAS for move fees. First mover is drawn on chain when revealed.`}
                </span>
              </label>
            ) : null}
            {kind === 'dead_switch' ? (
              <label className="cs-field" htmlFor={`${uid}-heir`}>
                <span className="cs-field-label">Heir, a Kaspa address or x only key</span>
                <input id={`${uid}-heir`} className="cs-input" autoComplete="off" spellCheck={false} placeholder="kaspa:q..." value={form.heirPk} onChange={(e) => set('heirPk', e.target.value)} />
                <span className="cs-field-hint">The only key the coin can go to if you stop checking in.</span>
              </label>
            ) : null}
          </div>
        ) : null}
        {step === 'time' ? (
          <div className="cs-fields">
            <fieldset className="cs-field">
              <legend className="cs-field-label">{tk === 'interval' ? 'Check in at least every' : tk === 'move' ? 'Each player has this long per move' : kind === 'tic_match' ? 'A second player can join for' : 'Deposits close in'}</legend>
              <div className="cs-choices" role="radiogroup">
                {TIME_PRESETS[tk].filter(([, d]) => d >= lo && d <= hi).map(([label, d]) => (
                  <Choice key={d} on={Number(form.closeInDaa) === d} onClick={() => set('closeInDaa', String(d))}>{label}</Choice>
                ))}
              </div>
            </fieldset>
            <label className="cs-field" htmlFor={`${uid}-daa`}>
              <span className="cs-field-label">Or a custom DAA count</span>
              <input id={`${uid}-daa`} className="cs-input cs-mono" inputMode="numeric" value={form.closeInDaa} onChange={(e) => set('closeInDaa', e.target.value.replace(/[^0-9]/g, ''))} />
              <span className="cs-field-hint">{lo.toLocaleString('en-US')} to {hi.toLocaleString('en-US')} DAA. About {durationText(form.closeInDaa) || 'nothing'} at 10 blocks a second.</span>
            </label>
          </div>
        ) : null}
        {step === 'fee' ? (
          <div className="cs-fields">
            <fieldset className="cs-field">
              <legend className="cs-field-label">Event fee: {feeRangeText(kind, kindsRow?.fee)}</legend>
              <span className="cs-field-hint">The event creator set this fee once when the event was published. Every entry of this event pays it into the event's one fee vault.</span>
            </fieldset>
          </div>
        ) : null}
        {step === 'review' ? (
          <div className="cs-fields">
            <dl className="cs-review">
              {review.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
            </dl>
            {!address ? (
              <button type="button" className="cs-btn cs-btn-solid cs-btn-wide" onClick={openWallet}>Connect Covex Wallet</button>
            ) : (
              <button type="button" className="cs-btn cs-btn-solid cs-btn-wide" onClick={build} disabled={busy}>{busy ? 'Building the covenant' : built ? 'Build it again' : 'Build the covenant'}</button>
            )}
            <p className="cs-fine">{creator ? <>Creator key <ChainId value={creator} kind="pubkey" /> from your connected wallet.</> : 'Your connected wallet key becomes the creator.'}</p>
            {built ? (
              <div className="cs-built" role="status">
                <p className="cs-note-title">Covenant built. Nothing is signed or sent yet.</p>
                <dl className="cs-review cs-review-tight">
                  <div><dt>Address</dt><dd className="cs-mono cs-break">{built.address}</dd></div>
                  <div><dt>Script</dt><dd>{Math.round(String(built.redeem_hex || '').length / 2).toLocaleString('en-US')} bytes</dd></div>
                  {built.template_hash ? <div><dt>Event script</dt><dd><ChainId value={built.template_hash} kind="script" /></dd></div> : null}
                  <div><dt>Funds</dt><dd>{kasText(built.stakeSompi)}</dd></div>
                </dl>
                <CreateSign kind={createKind} path={built.requestPath} gameTitle={game?.title || createKind} body={built.requestBody} stakeSompi={built.stakeSompi} commitHex={built.commitHex || ''} listingId={listingId} />
              </div>
            ) : null}
          </div>
        ) : null}
        {err ? <p className="cs-error" role="alert">{err}</p> : null}
      </div>
      <div className="cs-create-nav">
        {i > 0 ? <button type="button" className="cs-btn cs-btn-ghost" onClick={back}>Back</button> : <span />}
        {i < steps.length - 1 ? <button type="button" className="cs-btn cs-btn-solid" onClick={next}>Next</button> : null}
      </div>
    </div>
  );
}
