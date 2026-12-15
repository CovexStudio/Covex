// A script-free page preview for one covenant. A button is enabled only when
// the id is in the supplied index, the entry has a tested witness, and the
// wallet path can sign that sighash. This module does not submit or send KAS.

import { amountSignJson } from './amountSignRequest.js';
import { unsignedAmountTx } from './covenantTx.js';
import { readPost } from './testnetPost.js';
import { escapeHtml } from './studioAuthoring.js';

const BUILDERS = Object.freeze({
  keep: 1000,
  lower: 900,
});

/** Tag witnesses a local engine run accepted. They are not amount-state entries. */
const TAG_WITNESSES = Object.freeze({
  ping: '0481876f37',
});

const FACES = Object.freeze({
  merge: 'Merge two counters',
  hold: 'Hold this counter',
  keep: 'Keep the amount',
  lower: 'Lower the amount',
});

function faceFor(name) {
  return FACES[name] || name;
}

function clean(value, limit) {
  return String(value || '').replace(/[\u0000-\u001f]/g, '').slice(0, limit);
}

export function designFor({ title, entries, bytes } = {}) {
  const names = [];
  for (const entry of entries || []) {
    const name = clean(entry, 40);
    if (name && !names.includes(name)) names.push(name);
  }
  return {
    title: clean(title, 80) || 'Covenant',
    sentence: 'This page describes the covenant. It does not send KAS.',
    bytes: Number.isFinite(bytes) && bytes > 0 ? bytes : 0,
    buttons: names.map((name) => ({ entry: name, label: faceFor(name) })),
    publishes: false,
  };
}

const WITNESSED = new Set(['keep', 'lower']);

export function bindingState({ entry, covenantId, index, walletReady = true } = {}) {
  const name = clean(entry, 40);
  const closed = { enabled: false, signed: false, broadcast: false, submitted: false, publishes: false, entry: name };
  if (!WITNESSED.has(name)) {
    return { ...closed, state: 'no-witness', reason: 'This button is off. This entry has no tested witness. It does not send KAS.' };
  }
  const listed = readPost(index, covenantId);
  if (!listed.ok) {
    return { ...closed, state: 'witness-not-indexed', reason: 'This button is off. This entry has a witness and is not indexed. It does not send KAS.' };
  }
  if (walletReady !== true) {
    return { ...closed, state: 'witness-not-indexed', reason: 'This button is off. The wallet path is not on this request. It does not send KAS.' };
  }
  const amount = BUILDERS[name];
  const tx = unsignedAmountTx(amount);
  const sign = amountSignJson(amount);
  if (!tx.ok || !sign.ok) {
    return { ...closed, state: 'no-witness', reason: 'This button is off. The witness did not build. It does not send KAS.' };
  }
  return {
    enabled: true,
    signed: false,
    broadcast: false,
    submitted: false,
    publishes: false,
    state: 'indexed-ready',
    entry: name,
    sighashHex: tx.sighashHex,
    witnessHex: tx.witnessHex,
    feeSompi: tx.input.valueSompi - tx.output.valueSompi,
    version: tx.version,
    stateAmount: tx.output.stateAmount,
    reason: 'This button builds the unsigned spend and asks the wallet to sign. It does not send KAS by itself.',
  };
}

export function preparePageButton({ entry, covenantId, index, walletReady = true } = {}) {
  const name = clean(entry, 40);
  const closed = { enabled: false, signed: false, broadcast: false, fundable: false, publishes: false };
  const listed = readPost(index, covenantId);
  if (!listed.ok) {
    return { ...closed, entry: name, reason: 'This button is off. This id is not in the index. It does not send KAS.' };
  }
  const tag = TAG_WITNESSES[name];
  if (tag) {
    return {
      enabled: true,
      signed: false,
      broadcast: false,
      fundable: false,
      publishes: false,
      entry: name,
      witnessHex: tag,
      reason: 'This button builds the unsigned spend. It does not send KAS. This page does not submit it.',
    };
  }
  const amount = BUILDERS[name];
  if (!amount) {
    return { ...closed, entry: name, reason: 'This button is off. This entry has no tested witness. It does not send KAS.' };
  }
  if (walletReady !== true) {
    return { ...closed, entry: name, reason: 'This button is off. The wallet path is not on this request. It does not send KAS.' };
  }
  const tx = unsignedAmountTx(amount);
  const sign = amountSignJson(amount);
  if (!tx.ok || !sign.ok) {
    return { ...closed, entry: name, reason: 'This button is off. The witness did not build. It does not send KAS.' };
  }
  return {
    enabled: true,
    signed: false,
    broadcast: false,
    fundable: false,
    publishes: false,
    entry: name,
    sighashHex: tx.sighashHex,
    witnessHex: tx.witnessHex,
    inputSompi: tx.input.valueSompi,
    outputSompi: tx.output.valueSompi,
    outputState: tx.output.stateAmount,
    reason: 'This button builds the unsigned transaction. It does not send KAS. This page does not submit it.',
  };
}

export function pageHtml(design, context) {
  const row = design || designFor({});
  const buttons = (row.buttons || []).map((button) => {
    const entry = button.entry || button.label;
    const action = preparePageButton({ entry, ...context });
    const disabled = action.enabled ? '' : ' disabled';
    const why = escapeHtml(action.reason || 'This button is off. It does not send KAS.');
    return `<div class="act"><button type="button"${disabled}>${escapeHtml(button.label || entry)}</button><p class="why">Entry ${escapeHtml(entry)}. ${why}</p></div>`;
  }).join('');
  const size = row.bytes ? `${escapeHtml(String(row.bytes))} bytes. ` : '';
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;background:#07080c;color:#f7f8fa;font-family:ui-sans-serif,system-ui,sans-serif;}main{max-width:28rem;margin:0 auto;padding:20px 18px 28px;} .kicker{margin:0;font-size:11px;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:#49eacb;} h1{margin:8px 0 0;font-size:28px;line-height:1.15;letter-spacing:-.02em;} .lead{margin:12px 0 0;font-size:15px;line-height:1.5;color:#e7e9ee;} .meta{margin:10px 0 0;font-size:13px;line-height:1.45;color:#c8c8cc;} .actions{display:grid;gap:14px;margin-top:18px;} button{display:flex;align-items:center;min-height:44px;width:100%;padding:0 16px;border:0;border-radius:999px;background:#49eacb;color:#04120e;font:600 14px/1.2 inherit;text-align:left;} button:disabled{background:#17211f;color:#f7f8fa;} .why{margin:6px 2px 0;font-size:12px;line-height:1.45;color:#c8c8cc;}</style></head><body><main><p class="kicker">Covenant</p><h1>${escapeHtml(row.title)}</h1><p class="lead">${escapeHtml(row.sentence)}</p><p class="meta">${size}The buttons do not send KAS.</p><div class="actions">${buttons}</div></main></body></html>`;
  if (/<script|javascript:|onerror=/i.test(html)) {
    return '<!DOCTYPE html><html><body><p>This preview has no page script.</p></body></html>';
  }
  return html;
}
