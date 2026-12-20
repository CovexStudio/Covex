export const PART_KINDS = [
  ['value', 'Live value', 'One state field, kept up to date'],
  ['state', 'State list', 'Every state field with its name'],
  ['locked', 'Locked amount', 'The KAS the covenant holds now'],
  ['action', 'Action', 'A form that spends through one entry'],
  ['when', 'Show when', 'Shows its content only while a rule holds'],
];
export const OPS = ['=', '!=', '>', '>=', '<', '<='];
export const FORMATS = [['auto', 'As it is'], ['number', 'Number with commas'], ['kas', 'KAS from sompi'], ['short', 'Short hex']];

const safeId = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const words = (s) => String(s || '').replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

export function newPart(kind, contract, list = []) {
  const fields = contract?.fields || [];
  const entries = Object.values(contract?.entries || {});
  const base = kind + '-' + (kind === 'action' ? safeId(entries[0]?.name || 'spend') : safeId(fields[0]?.name || 'part'));
  let id = base; let n = 2;
  while (list.some((p) => p.id === id)) { id = base + '-' + n; n += 1; }
  if (kind === 'value') return { id, kind, field: fields[0]?.name || '', format: 'auto' };
  if (kind === 'state') return { id, kind };
  if (kind === 'locked') return { id, kind };
  if (kind === 'when') return { id, kind, field: fields[0]?.name || '', op: '=', value: '0', text: '' };
  if (kind === 'opcode') return { id, kind, opcode: '', entry: '', label: '' };
  const e = entries[0];
  return { id, kind: 'action', entry: e?.name || '', label: cap(words(e?.name || 'Send')), keep: true, args: {}, next: {} };
}

export function readParts(text) {
  if (!String(text || '').trim()) return { ok: true, parts: [] };
  try {
    const j = JSON.parse(text);
    const parts = Array.isArray(j) ? j : Array.isArray(j?.parts) ? j.parts : null;
    if (!parts) return { ok: false, parts: [], error: 'covex-parts.json needs a parts list.' };
    return { ok: true, parts: parts.filter((p) => p && typeof p === 'object' && p.id && p.kind) };
  } catch (e) {
    return { ok: false, parts: [], error: 'covex-parts.json is not valid JSON: ' + String(e.message || e).slice(0, 120) };
  }
}

export const partsJson = (parts) => JSON.stringify({ parts }, null, 2) + '\n';

function actionHtml(p, contract, extra = '') {
  const id = esc(p.id);
  const e = contract?.entries?.[p.entry];
  const inputs = (e?.params || []).filter((q) => q.type?.kind !== 'sig' && (p.args?.[q.name]?.from || 'input') === 'input');
  const rows = inputs.map((q) => '  <label>' + esc(cap(words(q.name))) + ' <input name="' + esc(q.name) + '"' + (q.type?.kind === 'int' ? ' inputmode="numeric"' : '') + ' required></label>');
  return '<form class="part-action" data-part="' + id + '"' + extra + '>\n' + rows.join('\n') + (rows.length ? '\n' : '') + '  <button type="submit">' + esc(p.label || 'Send') + '</button>\n  <output aria-live="polite"></output>\n</form>';
}

export function partHtml(p, contract) {
  const id = esc(p.id);
  if (p.kind === 'value') return '<span class="part-value" data-part="' + id + '">...</span>';
  if (p.kind === 'locked') return '<span class="part-locked" data-part="' + id + '">...</span>';
  if (p.kind === 'state') return '<dl class="part-state" data-part="' + id + '"></dl>';
  if (p.kind === 'opcode') {
    const op = esc(p.opcode || 'Opcode');
    if (!p.entry || !contract?.entries?.[p.entry]) return '<span class="part-opcode" data-part="' + id + '" data-opcode="' + op + '">' + op + '</span>';
    return actionHtml({ ...p, label: p.label || p.opcode }, contract, ' data-opcode="' + op + '"');
  }
  if (p.kind === 'when') return '<div class="part-when" data-part="' + id + '" hidden>\n  ' + (esc(p.text) || 'Shown while ' + esc(words(p.field)) + ' ' + esc(p.op) + ' ' + esc(p.value)) + '\n</div>';
  return actionHtml(p, contract);
}

export function partsJs(parts) {
  const clean = parts.map((p) => JSON.parse(JSON.stringify(p)));
  return [
    "import { watch, call, show, kas, CONTRACT } from './covex-kit.js';",
    '',
    'const parts = ' + JSON.stringify(clean, null, 2) + ';',
    '',
    "const all = (id) => document.querySelectorAll('[data-part=\"' + id + '\"]');",
    "const num = (v) => { try { return BigInt(String(v)); } catch (e) { return null; } };",
    "const fmt = (v, f) => { if (v == null) return 'Unavailable'; if (f === 'kas') return kas(v); if (f === 'number') { const n = num(v); return n === null ? show(v) : n.toLocaleString('en-US'); } if (f === 'short') { const s = show(v); return s.length > 14 ? s.slice(0, 6) + '...' + s.slice(-6) : s; } return show(v); };",
    "const test = (a, op, b) => { const x = num(a); const y = num(b); const l = x !== null && y !== null ? x : String(show(a)); const r = x !== null && y !== null ? y : String(b); if (op === '=') return l === r; if (op === '!=') return l !== r; if (op === '>') return l > r; if (op === '>=') return l >= r; if (op === '<') return l < r; return l <= r; };",
    "const words = (s) => String(s).replace(/_/g, ' ');",
    'let now = { state: null, coin: null };',
    '',
    'function paint() {',
    '  const s = now.state || {};',
    '  for (const p of parts) {',
    '    for (const el of all(p.id)) {',
    "      if (p.kind === 'value') el.textContent = now.state ? fmt(s[p.field], p.format) : 'Unavailable';",
    "      if (p.kind === 'locked') el.textContent = fmt(now.coin?.value_sompi ?? now.coin?.value, 'kas');",
    "      if (p.kind === 'when') el.hidden = !(s[p.field] != null && test(s[p.field], p.op, p.value));",
    "      if (p.kind === 'state') el.replaceChildren(...CONTRACT.fields.flatMap((f) => { const dt = document.createElement('dt'); dt.textContent = words(f.name); const dd = document.createElement('dd'); dd.textContent = now.state ? show(s[f.name]) : '...'; return [dt, dd]; }));",
    '    }',
    '  }',
    '}',
    '',
    'function wire() {',
    "  for (const p of parts.filter((x) => x.kind === 'action' || (x.kind === 'opcode' && x.entry && CONTRACT.entries[x.entry]))) {",
    '    for (const form of all(p.id)) {',
    "      if (form.dataset.wired) continue;",
    "      form.dataset.wired = '1';",
    "      form.addEventListener('submit', async (ev) => {",
    '        ev.preventDefault();',
    "        const out = form.querySelector('output');",
    "        const btn = form.querySelector('button[type=submit]');",
    "        if (btn?.disabled) return;",
    "        if (btn) btn.disabled = true;",
    "        if (out) out.textContent = 'Check it in Covex Wallet';",
    '        try {',
    "          if (!now.coin || now.coin.simulated) throw new Error('A live output must be verified before spending.');",
    '          const data = new FormData(form);',
    '          const e = CONTRACT.entries[p.entry];',
    '          const args = {};',
    "          for (const q of e.params) { if (q.type.kind === 'sig') continue; const a = (p.args || {})[q.name] || {}; args[q.name] = a.from === 'fixed' ? a.value : a.from === 'state' ? now.state?.[a.value] : data.get(q.name); }",
    '          const next = {};',
    '          for (const [k, n] of Object.entries(p.next || {})) {',
    "            if (!n || !n.mode || n.mode === 'same') continue;",
    "            if (n.mode === 'fixed') next[k] = n.value;",
    "            if (n.mode === 'input') next[k] = args[n.value] ?? data.get(n.value);",
    "            if (n.mode === 'add') { const v = num(now.state?.[k]); const delta = num(n.value); if (v === null || delta === null) throw new Error('Check the current state and amount.'); next[k] = String(v + delta); }",
    '          }',
    '          const r = await call(p.entry, args, { keep: p.keep !== false, state: next, expected: now.coin });',
    "          const id = r && (r.txid || r.tx_id);",
    "          if (out) out.textContent = r && r.ok === false ? 'Not sent: ' + (r.reply && r.reply.error ? r.reply.error : 'the network refused it') : id ? 'Submitted ' + id + '. Awaiting confirmation.' : 'Submission unknown. Check the transaction history before retrying.';",
    '        } catch (err) {',
    "          if (out) out.textContent = String(err?.message || 'Check transaction history before retrying.');",
    '        } finally {',
    '          if (btn) btn.disabled = false;',
    '        }',
    '      });',
    '    }',
    '  }',
    '}',
    '',
    'wire();',
    'paint();',
    "const fresh = (m) => !(m.target.closest && m.target.closest('[data-part]')) && Array.from(m.addedNodes).some((n) => n.nodeType === 1 && (n.matches('[data-part]') || n.querySelector('[data-part]')));",
    'new MutationObserver((list) => { if (list.some(fresh)) { wire(); paint(); } }).observe(document.body, { childList: true, subtree: true });',
    'watch((state, coin) => { now = { state, coin }; paint(); });',
    '',
  ].join('\n');
}

export function partLabel(p, contract) {
  if (p.kind === 'value') return 'Live ' + words(p.field || 'value');
  if (p.kind === 'state') return 'State list';
  if (p.kind === 'locked') return 'Locked amount';
  if (p.kind === 'opcode') return (p.opcode || 'Opcode') + (p.entry && contract?.entries?.[p.entry] ? ', spends ' + words(p.entry) : ', label');
  if (p.kind === 'when') return 'Show when ' + words(p.field) + ' ' + p.op + ' ' + p.value;
  const e = contract?.entries?.[p.entry];
  return (p.label || 'Action') + (e ? ', ' + words(e.name) : '');
}
