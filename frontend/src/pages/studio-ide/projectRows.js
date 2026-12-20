import { plainName } from './projectName.js';

const HEX64 = /^[0-9a-f]{64}$/;

export function pickerId(value) {
  const id = String(value || '').trim().toLowerCase().replace(/^0x/, '');
  return HEX64.test(id) ? id : '';
}

export function kas(sompi) {
  if (!/^\d{1,20}$/.test(String(sompi)) || (typeof sompi === 'number' && !Number.isSafeInteger(sompi))) return '';
  const n = BigInt(sompi);
  if (n>18446744073709551615n) return "";
  const fraction = String(n % 100000000n).padStart(8, '0').replace(/0+$/, '');
  return (n / 100000000n).toLocaleString('en-US') + (fraction ? '.' + fraction : '') + ' KAS';
}

export function pickerRows(mine = [], drafts = [], saved = []) {
  const rows = new Map();
  function add(raw, kind, name, detail, at) {
    const id = pickerId(raw);
    if (!id) return;
    const time = Number(at) || 0;
    const existing = rows.get(id);
    if (existing) {
      // Local funding and draft records retain their identity. A newer saved
      // workspace can still supply the project's title and most recent edit.
      if (kind === 'Saved on Covex' && time > existing.at) {
        existing.at = time;
        if (name) existing.name = String(name);
      }
      return;
    }
    rows.set(id, { id, kind, name: String(name || 'Workspace'), detail, at: time });
  }
  for (const c of mine) if (c) add(c.covenant_id || c.txid, c.claimed ? 'Claimed' : 'Funded', plainName(c.contract) || 'Covenant', kas(c.sompi), c.saved_at);
  for (const d of drafts) if (d) add(d.id, 'Draft', plainName(d.contract) || 'Draft', 'Not funded yet', d.saved_at);
  for (const w of saved) {
    if (!w) continue;
    if (w.kind === 'On Covex') add(w.id, w.kind, w.name, '', w.at);
    else add(w.covenant || w.cid || w.id, 'Saved on Covex', w.name || plainName(w.contract), w.rev ? 'Revision ' + w.rev : '', w.updated * 1000);
  }
  return [...rows.values()].sort((a, b) => b.at - a.at);
}

export function walletRows(projects = [], address = '') {
  const me = String(address || '').trim();
  if (!me) return [];
  const out = [];
  for (const p of projects) {
    if (String(p?.owner_address || '').trim() !== me || !Array.isArray(p?.record?.roots)) continue;
    for (const root of p.record.roots) {
      const id = pickerId(root?.covenant_id);
      if (id) out.push({ id, kind: 'On Covex', name: p.record.name || plainName(root?.contract) || 'Covenant', detail: '', at: (p.updated_at || p.created_at || 0) * 1000 });
    }
  }
  return out;
}
