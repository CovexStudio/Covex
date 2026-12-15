// The Coin rule tool: one plain P2SH coin of this page, read in words.
//
// It decodes the redeem bytes the page already holds (key only, key after a block score,
// key after the coin has aged, key plus a secret), shows the live state the page already
// read from Kaspa (tip score, the coin's own score, the verified amount), and says plainly
// whether the coin can move now. Its two buttons hand an action to the page through
// publishCovenantAction, exactly like every other spend tool: the page opens Covex Wallet,
// prepares the spend, checks it, and broadcasts. This module does not sign, fetch, or send.
//
// OWNER RULE t14u (a rule the creator can empty must never take KAS from visitors): on every
// shape here the named key alone can move the coin, so Add is offered ONLY to a connected
// wallet whose key IS the key in the rule. Everyone else gets a read-only note. An unread
// shape offers no Add at all.
import { useContext, useState } from 'react';
import { WalletContext } from '../components/WalletContext';
import { publishCovenantAction } from './studioAction.js';
import { validateButtonLabel } from './studioLabels.js';
import { schnorrXonlyHexFromAddress } from './multiparty/kaspaAddress.js';
import { CREATOR_KEY_DEPOSIT_NOTE, coinRuleAddAllowed, readCoinRule } from './coinRule.js';

const DAA_PER_SECOND = 10;

export { readCoinRule, coinRuleAddAllowed };

/** Plain words for the rule. No em or en dashes. */
export function coinRuleSentence(rule) {
  if (rule.shape === 'key') return 'The named key can move this coin at any time. No other key can.';
  if (rule.shape === 'after-score') return `The named key can move this coin once Kaspa passes block score ${rule.score.toLocaleString('en-US')}.`;
  if (rule.shape === 'after-age') return `The named key can move this coin once it has aged ${rule.age.toLocaleString('en-US')} blocks, ${roughTime(rule.age)} after it lands.`;
  if (rule.shape === 'key-secret') return 'The named key can move this coin together with a secret. Only the hash of the secret is on chain.';
  return 'This tool reads four plain rules. This coin uses a different one.';
}

export function roughTime(blocks) {
  const s = Math.max(0, Number(blocks) || 0) / DAA_PER_SECOND;
  if (s < 90) return `about ${Math.max(1, Math.round(s))} seconds`;
  if (s < 5400) return `about ${Math.round(s / 60)} minutes`;
  if (s < 172800) return `about ${(s / 3600).toFixed(1)} hours`;
  return `about ${Math.round(s / 86400)} days`;
}

const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };

/** The coin's state from what the page already read. */
export function coinRuleState(rule, live = {}) {
  const tip = num(live.tip_daa);
  const coinDaa = num(live.utxo_daa);
  const lock0 = Array.isArray(live.page_locks) ? live.page_locks[0] : null;
  const verified = typeof lock0?.amount_kas === 'number' && Number.isFinite(lock0.amount_kas) ? lock0.amount_kas : null;
  const present = coinDaa !== null || (verified !== null && verified > 0);
  const opensAt = rule.shape === 'after-score' ? rule.score
    : rule.shape === 'after-age' && coinDaa !== null ? coinDaa + rule.age : null;
  let status;
  if (!present && (tip === null || verified === null)) status = { tone: 'quiet', key: 'reading', text: 'Reading the coin' };
  else if (!present) status = { tone: 'quiet', key: 'moved', text: 'Already moved' };
  else if (rule.shape === 'other') status = { tone: 'quiet', key: 'other', text: 'On chain' };
  else if (opensAt !== null && tip !== null && tip < opensAt) status = { tone: 'wait', key: 'waiting', text: `Opens in ${roughTime(opensAt - tip)}` };
  else if (opensAt !== null && tip === null) status = { tone: 'quiet', key: 'reading', text: 'Reading the block score' };
  else if (rule.shape === 'key-secret') status = { tone: 'ok', key: 'secret', text: 'Opens with the secret' };
  else status = { tone: 'ok', key: 'open', text: 'Can move now' };
  return { tip, coinDaa, opensAt, amount: verified, present, status };
}

/** Who may press Move: anyone not yet connected (the page connects, the wallet decides), or the named key. */
export function coinRuleMove(rule, state, viewerAddress) {
  if (rule.shape === 'other') return { ok: false, why: 'This tool does not move this rule. Use the page controls above.' };
  if (!state.present) return { ok: false, why: 'This coin has already moved.' };
  if (state.status.key === 'waiting') return { ok: false, why: `${state.status.text}.` };
  if (state.status.key === 'reading') return { ok: false, why: '' };
  const viewer = schnorrXonlyHexFromAddress(String(viewerAddress || ''));
  if (viewerAddress && viewer !== rule.key) return { ok: false, why: 'The connected wallet is a different key, so it cannot move this coin.' };
  return { ok: true, why: '' };
}

/** The page message Move hands over: the page's reviewed spend sheet does the wallet work. */
export function coinRuleMoveIntent(rule) {
  return { type: 'COVENANT_ACTION', action: rule.shape === 'key-secret' ? 'reveal' : 'spend', outcome: null, amountKas: null };
}

/** The page message Add hands over, or a plain note when the amount is not usable. */
export function coinRuleAddIntent(raw) {
  const v = String(raw ?? '').trim();
  if (!/^\d+(\.\d{1,8})?$/.test(v) || Number(v) < 0.2) return { note: 'Enter at least 0.2 KAS, for example 1 or 0.5.' };
  return { message: { type: 'COVENANT_ACTION', action: 'deposit', outcome: null, amountKas: Number(v) } };
}

const TONE = { ok: 'var(--tok-accent, #49EACB)', wait: '#F0B35B', quiet: 'var(--tok-muted, #9AA4B2)' };
const quiet = { color: 'var(--tok-muted, #9AA4B2)', fontSize: 'calc(var(--tok-type, 16px) * 0.875)', margin: 0, overflowWrap: 'anywhere' };
const label = { ...quiet, fontSize: 'calc(var(--tok-type, 16px) * 0.75)', textTransform: 'uppercase', letterSpacing: '0.08em' };
const btn = { font: 'inherit', fontWeight: 700, minHeight: 44, borderRadius: 'var(--tok-radius, 12px)', padding: '0 18px', cursor: 'pointer' };

function cleanLabel(raw, fallback) {
  const checked = validateButtonLabel(raw);
  return checked.ok ? checked.label : fallback;
}

export function CoinRuleBody({ live, moveLabel, addLabel, ownerNote }) {
  const wallet = useContext(WalletContext);
  const viewer = wallet?.address || '';
  const [amount, setAmount] = useState('1');
  const [note, setNote] = useState('');
  const rule = readCoinRule(live?.redeem_script_hex);
  const state = coinRuleState(rule, live || {});
  const move = coinRuleMove(rule, state, viewer);
  const mayAdd = state.present && coinRuleAddAllowed(rule, viewer);
  const moveText = cleanLabel(moveLabel, 'Move to my wallet');
  const addText = cleanLabel(addLabel, 'Add KAS');
  const amountText = state.amount !== null ? `${state.amount.toLocaleString('en-US', { maximumFractionDigits: 8 })} KAS` : '';

  const onMove = (e) => {
    e.preventDefault();
    if (!move.ok) return;
    publishCovenantAction(coinRuleMoveIntent(rule));
  };
  const onAdd = (e) => {
    e.preventDefault();
    if (!coinRuleAddAllowed(rule, viewer)) return;
    const next = coinRuleAddIntent(amount);
    setNote(next.note || '');
    if (next.message) publishCovenantAction(next.message);
  };

  const facts = [
    ['Block score now', state.tip !== null ? Math.floor(state.tip).toLocaleString('en-US') : ''],
    ['Coin landed at', state.coinDaa !== null ? state.coinDaa.toLocaleString('en-US') : ''],
    ['Opens at score', state.opensAt !== null ? state.opensAt.toLocaleString('en-US') : ''],
    ['Named key', rule.key ? `${rule.key.slice(0, 6)}...${rule.key.slice(-6)}` : ''],
  ].filter(([, v]) => v);

  return (
    <section className="cvx-tool cvx-tool-coin-rule" data-coin-rule={rule.shape} style={{ display: 'grid', gap: 'var(--tok-space, 16px)', minWidth: 0 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <span data-coin-amount style={{ fontSize: 'calc(var(--tok-type, 16px) * 2)', fontWeight: 800, fontVariantNumeric: 'tabular-nums', color: 'var(--tok-text, #F3F5F8)' }}>{amountText}</span>
        <span data-coin-status={state.status.key} style={{ color: TONE[state.status.tone], border: '1px solid currentColor', borderRadius: 999, padding: '3px 12px', fontSize: 'calc(var(--tok-type, 16px) * 0.8125)', whiteSpace: 'nowrap' }}>{state.status.text}</span>
      </div>
      <p data-coin-rule-text style={{ margin: 0, color: 'var(--tok-text, #F3F5F8)', maxWidth: '64ch' }}>{coinRuleSentence(rule)}</p>
      {facts.length ? (
        <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '10px 18px' }}>
          {facts.map(([k, v]) => (
            <div key={k} style={{ minWidth: 0 }}>
              <dt style={label}>{k}</dt>
              <dd style={{ margin: '2px 0 0', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>{v}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
        {rule.shape !== 'other' ? (
          <button type="button" data-coin-move onClick={onMove} disabled={!move.ok} style={{ ...btn, border: 0, background: 'var(--tok-accent, #49EACB)', color: 'var(--tok-bg, #05050A)', opacity: move.ok ? 1 : 0.45, cursor: move.ok ? 'pointer' : 'not-allowed' }}>{moveText}</button>
        ) : null}
        {mayAdd ? (
          <form onSubmit={onAdd} data-coin-add style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
            <label style={{ display: 'grid', gap: 4, ...quiet }}>
              <span>KAS to add under this rule</span>
              <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" autoComplete="off" style={{ minHeight: 44, width: 140, borderRadius: 'var(--tok-radius, 12px)', border: '1px solid color-mix(in srgb, var(--tok-text, #F3F5F8) 22%, transparent)', background: 'transparent', color: 'var(--tok-text, #F3F5F8)', padding: '0 12px', font: 'inherit' }} />
            </label>
            <button type="submit" style={{ ...btn, background: 'transparent', color: 'var(--tok-accent, #49EACB)', border: '1px solid var(--tok-accent, #49EACB)' }}>{addText}</button>
          </form>
        ) : null}
      </div>
      {move.why ? <p data-coin-move-why style={quiet}>{move.why}</p> : null}
      {note ? <p role="status" style={quiet}>{note}</p> : null}
      {!mayAdd && rule.shape !== 'other' ? (
        <p data-coin-owner-note style={quiet}>{String(ownerNote || '').trim() || CREATOR_KEY_DEPOSIT_NOTE}</p>
      ) : null}
    </section>
  );
}
