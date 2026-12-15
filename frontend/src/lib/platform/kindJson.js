// kindJson.js (grokbot3 CS-30 R4). The Instances settings of an event written as JSON, in the same
// form the signed record stores (slug, title, instance, action, fields, phases), both ways.
import { buildRecord } from './workbench.js';

export const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const slugProblem = (s) => (!s || SLUG.test(s) ? '' : 'The slug is 1 to 40 lowercase letters, digits and dashes, starting with a letter or digit.');

/** The form state as the JSON the record stores. */
export function kindToJson(kind) {
  const rec = buildRecord({ name: '', summary: '', contracts: [], roots: [], kind: { ...kind, enabled: true } });
  return JSON.stringify(rec.kind, null, 2);
}

/** JSON (the record form) into the form state. Throws a plain sentence on a problem. */
export function kindFromJson(text) {
  let k;
  try { k = JSON.parse(String(text || '')); } catch (e) { throw new Error(`This is not JSON: ${e.message}`); }
  if (!k || typeof k !== 'object' || Array.isArray(k)) throw new Error('Write one object with slug, title, instance, action, fields and phases.');
  const slug = String(k.slug || '').trim();
  const bad = slugProblem(slug);
  if (bad) throw new Error(bad);
  if (k.fields !== undefined && !Array.isArray(k.fields)) throw new Error('fields is a list.');
  const fields = (k.fields || []).map((f, i) => {
    if (!f || typeof f !== 'object' || !f.key) throw new Error(`Field ${i + 1} needs a key.`);
    return {
      key: String(f.key).replace(/[^A-Za-z0-9_]/g, ''), label: String(f.label || ''), from: String(f.from || 'value'), format: String(f.format || 'kas'),
      enumText: f.enum && typeof f.enum === 'object' ? Object.entries(f.enum).map(([a, b]) => `${a}: ${b}`).join(', ') : '',
    };
  });
  const ph = k.phases && typeof k.phases === 'object' ? k.phases : null;
  const list = (v) => (Array.isArray(v) ? v.join(', ') : '');
  return {
    enabled: true, slug, title: String(k.title || ''), instance: String(k.instance || ''), action: String(k.action || ''), fields,
    phaseField: ph ? String(ph.field || '') : '', open: ph ? list(ph.open) : '', live: ph ? list(ph.live) : '', done: ph ? list(ph.done) : '',
  };
}
