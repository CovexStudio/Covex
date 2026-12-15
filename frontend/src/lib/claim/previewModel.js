// previewModel.js (grokbot3 CC-29). The Details and the live site preview that Build shows right
// after a compile, from the source and the compile result alone: the same extractor and the same
// site model the claimed site uses, so what is previewed is what the site will read from the
// code. Pure. A source the extractor cannot read gives { ok: false } and a sentence.
import { extractSpec, summarize } from '../covenantSpec/extract.js';
import { bytesToHex, decodeState, fieldLabel, readableText, siteModel } from './claimModel.js';
import { compileFacts } from './genesisPlan.js';

const ctorValue = (a) => {
  if (!a) return undefined;
  if (a.kind === 'int' || a.kind === 'bool') return String(a.value ?? a.data);
  const v = Array.isArray(a.value) ? a.value : Array.isArray(a.data) ? a.data : null;
  return v ? bytesToHex(v) : a.value !== undefined ? String(a.value) : undefined;
};

/** Plain sentences of the covenant, no dashes, no raw code names. */
export function detailLines(spec) {
  const names = (spec?.constants || []).map((c) => c.name);
  try {
    return summarize(spec)
      .map((l) => String(l).replace(/\s*[\u2013\u2014]\s*/g, ', '))
      .filter((l) => l && !/template/i.test(l))
      .map((l) => readableText(l, names));
  } catch { return []; }
}

export function previewModel({ source, result }) {
  let spec = null;
  try { spec = source && String(source).trim() ? extractSpec(source) : null; } catch { spec = null; }
  if (!spec) return { ok: false, error: 'The details show once the source reads as a SilverScript contract.' };
  let facts = null;
  try { facts = compileFacts(result); } catch { facts = null; }
  const fields = spec.fields || [];
  const state = facts ? decodeState(facts.redeemHex, facts.stateSpan, fields) : {};
  const ctor = {};
  (spec.params || []).forEach((p, i) => { const v = ctorValue((result?.constructor_args || [])[i]); if (v !== undefined) ctor[p.name] = v; });
  const extra = (spec.params || []).filter((p) => !fields.some((f) => f.name === p.name || f.name === p.name.replace(/^init_/, '')) && ctor[p.name] !== undefined);
  const model = siteModel({ spec: { ...spec, fields: [...fields, ...extra] }, claim: { site: {}, named_keys: [] }, state: { ...ctor, ...state } });
  const missing = (spec.params || []).filter((p) => ctor[p.name] === undefined).map((p) => fieldLabel(p.name));
  return { ok: true, spec, facts, lines: detailLines(spec), model, missingValues: missing, name: fieldLabel(spec.contract || 'Covenant') };
}
