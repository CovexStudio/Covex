// eventDetails.js . The Details section Covex writes for every event
// deployed from Studio. Everything here comes from what Covex already stores for the event (the
// signed record with every contract source, the pinned compiler's output, the deploy log) and from
// the chain. The creator writes none of it and cannot hide it. Nothing here knows any event or kind.
import { LOCKTIME_THRESHOLD } from '../daa.js';
import { eventUtc, priceTextE8 } from '../eventNumbers.js';
import { extractSpec, summarize, creatorNote, thresholdWho, noDash, visitorWords } from '../covenantSpec/extract.js';
import { decodeState, hexToBytes, bytesToHex, blake2b32, p2shSpkHex } from './codec.js';
import { p2shAddressOf } from '../claim/claimModel.js';
import { kasText, daaText, durationText } from './kindView.js';
import { plainAmount, fieldLabels, resultWords, clockCondition, clockLock, tankSelector, labelWords } from './plainAmount.js';
import { stripComments } from './stripComments.js';
import { hashHex } from './companions.js';
import { readResolution } from '../resolutionRule.js';
import { describeResolution } from '../resolutionWords.js';


const HEX = /^[0-9a-f]*$/i;
const plain = (t) => noDash(visitorWords(String(t ?? '')));

/**
 * silverc constructor value as text: numbers stay numbers, bytes become hex. A list or struct value
 * (silverc's portable form, kind "array" or "struct") keeps every item: `items` holds each one in
 * the same shape, and `text` joins them, so a pubkey[5] never shows as one run of bytes.
 */
export function ctorText(arg) {
  if (!arg || typeof arg !== 'object') return { text: String(arg ?? ''), hex: false };
  const v = arg.value !== undefined ? arg.value : arg.data;
  const kind = String(arg.kind || '');
  const isItem = (x) => x && typeof x === 'object' && !Array.isArray(x) && ('kind' in x || 'value' in x || 'data' in x);
  if (Array.isArray(v) && (kind === 'array' || v.some(isItem))) {
    const items = v.map((x) => (isItem(x) ? ctorText(x) : ctorText({ kind: typeof x === 'number' ? 'int' : '', value: x })));
    return { text: items.map((x) => x.text).join(', '), hex: false, kind: kind || 'array', items };
  }
  if (kind === 'struct' && v && typeof v === 'object' && !Array.isArray(v)) {
    const items = Object.entries(v).map(([k, x]) => ({ name: k, ...(isItem(x) ? ctorText(x) : ctorText({ value: x })) }));
    return { text: items.map((x) => `${x.name}: ${x.text}`).join(', '), hex: false, kind, items };
  }
  if (Array.isArray(v)) return { text: bytesToHex(Uint8Array.from(v.map((x) => Number(x) & 255))), hex: true, kind };
  if (typeof v === 'string' && HEX.test(v) && v.length >= 16 && kind !== 'int') return { text: v.toLowerCase(), hex: true, kind };
  if (typeof v === 'boolean') return { text: v ? 'true' : 'false', hex: false, kind };
  return { text: String(v ?? ''), hex: false, kind };
}

/** Plain words for one keeper expression: state.x reads as x, the built in names as words. */
export function exprText(e) {
  return String(e ?? '')
    .replace(/\bstate\.([A-Za-z_]\w*)/g, '$1')
    .replace(/\btip_daa\b/g, 'the current DAA score')
    .replace(/\bcoin_daa\b/g, "the coin's DAA score")
    .replace(/\bvalue\b/g, "the coin's value")
    .replace(/\bfee\b/g, 'the network fee')
    .replace(/\s*([*/+%])\s*/g, ' $1 ')
    .replace(/(\w)-(\w|\()/g, '$1 - $2')
    .replace(/\s+/g, ' ')
    .trim();
}

const OP_WORDS = { '==': 'is', '!=': 'is not', '>=': 'is at least', '<=': 'is at most', '>': 'is more than', '<': 'is less than' };

/** One step condition in words, with the creator's declared names for a status field. */
const wordsExpr = (x) => (/[*/+]|[\w)]\s*-\s*[\w(]/.test(String(x ?? '')) ? plainAmount(x) : exprText(x));

export function conditionText(w, enums = {}, labels = null) {
  const resField = (String(w?.left ?? '').match(/^(?:state\.)?(\w+)$/) || [])[1];
  const resText = labels && resField ? resultWords(resField, w?.op, w?.right, labels) : '';
  if (resText) return resText;
  const clock = clockCondition(w);
  if (clock) return clock;
  const sel = labels ? tankSelector(w?.left, labels) : '';
  if (sel) {
    if (w?.op === '>=' && String(w?.right) === 'fee') return `enough is left in ${sel} to pay the network fee`;
    const rr = String(w?.right ?? '');
    const rw = rr === 'fee' ? 'the network fee' : (/^[0-9]{6,}$/.test(rr) ? `${rr} sompi (${kasText(rr)})` : labelWords(wordsExpr(rr), labels));
    return `${sel} ${OP_WORDS[w?.op] || w?.op} ${rw}`;
  }
  const left = String(w?.left ?? '');
  const right = String(w?.right ?? '');
  const field = (left.match(/^state\.([A-Za-z_]\w*)$/) || [])[1];
  // Arithmetic reads as words, e.g. "198 percent of the stake plus the tw".
  const words = (x) => (/[*/+]|[\w)]\s*-\s*[\w(]/.test(x) ? plainAmount(x) : exprText(x));
  let r = words(right);
  if (field && enums[field] && /^\d+$/.test(right) && enums[field][right] !== undefined) r = `${right} (${enums[field][right]})`;
  else if (/^\d{9,}$/.test(right) && /daa/i.test(left)) r = `DAA ${right}`;
  else if (/^\d{6,}$/.test(right) && /stake|value|amount|pot|pool|price/i.test(left)) r = `${right} sompi (${kasText(right)})`;
  if (/^(state[.])?(t[wab])$/.test(left) && /^[0-9]{6,}$/.test(right)) r = `${right} sompi (${kasText(right)})`;
  const out = `${words(left)} ${OP_WORDS[w?.op] || w?.op} ${r}`;
  const done = labels ? labelWords(out, labels) : out;
  const bare = labels && /^(state\.)?(tw|tb|ta|moves|ply|turn|lm|claimed|prop_side|prop_ts)$/.test(left);
  return bare && !/^(the |[A-Z])/.test(done) ? 'the ' + done : done;
}

/** Who one step output pays, in words. */
export function payeeText(to, project) {
  const t = String(to || '');
  if (t === 'self') return 'the same contract, as the next coin of this covenant';
  if (t.startsWith('state.')) return `the wallet key held in the ${t.slice(6)} field`;
  if (t.startsWith('key:')) return `the wallet key ${t.slice(4)}`;
  if (t.startsWith('script:')) {
    const spk = t.slice(7).toLowerCase();
    for (const [name, c] of Object.entries(project?.compiled || {})) {
      if (c?.script_hex && p2shSpkHex(hexToBytes(c.script_hex)) === spk) return `${name} (${c.address})`;
    }
    const m = spk.match(/^aa20([0-9a-f]{64})87$/);
    if (m) return `the script address ${p2shAddressOf(m[1])}`;
    const k = spk.match(/^20([0-9a-f]{64})ac$/);
    if (k) return `the wallet key ${k[1]}`;
    return `the script ${spk}`;
  }
  return t;
}

/** The status names a creator declared for state fields on Explore, e.g. { phase: { 0: 'Open' } }. */
function declaredEnums(project) {
  const out = {};
  for (const f of project?.record?.kind?.fields || []) {
    if (f?.format === 'enum' && f.enum && /^state:/.test(String(f.from || ''))) out[String(f.from).slice(6)] = f.enum;
  }
  return out;
}

function paramText(p) {
  const k = p?.type?.kind || 'value';
  return `${k === 'fixed_bytes' ? `byte[${p.type.len}]` : k} ${p?.name || ''}`.trim();
}

/** Plain words for the entries the compiler reports, enriched from the source where it can be read. */
/** What the compiled script of one entry checks, counted from its opcodes. */
export function scriptWords(sc) {
  if (!sc || !sc.read) return '';
  const parts = [];
  const n = (k, one, many) => (sc[k] ? `${sc[k]} ${sc[k] === 1 ? one : many}` : '');
  for (const p of [n('sig', 'signature check', 'signature checks'), n('msgsig', 'signed message check', 'signed message checks'), n('proof', 'proof check', 'proof checks'), n('locktime', 'clock check', 'clock checks'), n('sequence', 'coin age check', 'coin age checks')]) if (p) parts.push(p);
  return parts.length ? `The compiled script of this entry makes ${parts.join(', ')}.` : 'The compiled script of this entry checks no signature, proof or clock.';
}

function entriesOf(comp, spec, ctor = []) {
  const fromSrc = Object.fromEntries((spec?.entries || []).map((e) => [e.name, e]));
  const ctorValue = (name) => { const a = ctor.find((x) => x.name === name); return a && !a.hex && !a.items ? a.text : null; };
  return Object.entries(comp?.entries || {}).map(([name, e]) => {
    const s = fromSrc[name];
    const params = (e.params || []).map(paramText);
    // Without a readable source Covex cannot say who may send an entry, so it never says anyone.
    const keyless = s ? !!s.keyless : false;
    let who = s ? s.who : 'Covex could not read the source of this entry, so it cannot say who may send it. Read the code before you rely on it.';
    if (s?.threshold && s.threshold.need == null) {
      const v = ctorValue(s.threshold.need_code);
      if (v != null) who = who.replace(thresholdWho(s.threshold), thresholdWho(s.threshold, v));
    }
    return {
      name,
      tag: e.dispatch_tag || '',
      gate: s?.gate || 'unknown',
      label: s?.tag || 'Read the code',
      params,
      keyless,
      who: plain(who),
      script: scriptWords(s?.script),
      signers: s?.signer_keys || [],
      when: (s?.when || []).map(plain),
      effect: (s?.effect || []).map(plain),
      ends: !!s?.ends,
      notes: s?.notes?.length ? plain(s.notes.join(' ')) : '',
      line: s?.line || 0,
      checks: (s?.requires || []).length,
    };
  });
}

/** Which job each contract does in this event, from the record's own declarations. */
function rolesOf(project, name) {
  const r = project?.record || {};
  const out = [];
  const comp = (r.contracts || []).find((c) => c?.name === name)?.companion_of;
  if (comp) out.push(`companion of ${comp}: its coins are made by ${comp} and are never listed or followed on their own`);
  if ((r.roots || []).some((x) => x.contract === name)) out.push('holds a root coin of this event');
  if (r.kind?.instance === name) out.push('each coin is one entry on Explore');
  if (r.fee_vault?.contract === name) out.push('creator fee vault');
  const steps = (r.steps || []).filter((s) => s.contract === name).length;
  if (steps) out.push(`${steps} ${steps === 1 ? 'step' : 'steps'} anyone can run`);
  return out;
}

/**
 * The whole Details model of one event. Pure: no network. `instances` are the coins Covex follows
 * for the event, `tip` the node's DAA score when it was read, `history` the deploy log rows.
 */
export function buildEventDetails(project, { instances = [], tip = null, history = [] } = {}) {
  const rec = project?.record || {};
  const compiled = project?.compiled || {};
  const enums = declaredEnums(project);
  // Details shows the code only, for every event and every creator. Comments are
  // removed for display, copy and download only; recordSource keeps the stored file for the hash check.
  const contracts = (rec.contracts || []).map((c) => {
    const comp = compiled[c.name] || {};
    let spec;
    const code = stripComments(String(c.source || ''));
    try { spec = code ? extractSpec(code, { compiled: comp }) : null; } catch { spec = null; }
    const names = spec?.params || [];
    const script = String(comp.script_hex || '');
    const ctorRows = (Array.isArray(c.ctor_args) ? c.ctor_args : []).map((a, i) => ({ name: names[i]?.name || `value ${i + 1}`, type: names[i]?.type || a?.kind || '', ...ctorText(a) }));
    const ctor = ctorRows;
    return {
      name: c.name,
      file: `${c.name}.sil`,
      source: code,
      recordSource: String(c.source || ''),
      sourceBytes: new TextEncoder().encode(code).length,
      sourceSha256: comp.source_sha256 || '',
      compilerSha256: comp.compiler_sha256 || '',
      ctor: ctorRows,
      resolution: resolutionOf(code, ctorRows),
      scriptHex: script,
      scriptBytes: script.length / 2,
      scriptHash: comp.script_hash || '',
      address: comp.address || '',
      companionOf: typeof c.companion_of === 'string' ? c.companion_of : '',
      codeHash: hashHex(comp.template_hash),
      stateFields: (comp.state_fields || []).map((f) => ({ name: f.name, type: f?.type?.kind === 'fixed_bytes' ? `byte[${f.type.len}]` : f?.type?.kind || '' })),
      stateBytes: Number(comp.state_len || 0),
      entries: entriesOf(comp, spec, ctor),
      // Covex's own words, from the code only. The creator's comment is kept apart, labelled as theirs.
      summary: spec ? summarize(spec).map(plain) : [],
      creatorNote: spec ? plain(creatorNote(spec)) : '',
      roles: rolesOf(project, c.name),
    };
  });
  const sourceOf = (name) => String((rec.contracts || []).find((c) => c.name === name)?.source || '');
  const steps = (rec.steps || []).map((s) => ({
    label: s.label,
    contract: s.contract,
    entry: s.entry,
    when: (s.when || []).map((w) => conditionText(w, enums, fieldLabels(sourceOf(s.contract)))).filter((t, i, a) => a.indexOf(t) === i),
    pays: (s.outputs || []).map((o) => ({ to: payeeText(o.to, project), value: exprText(o.value), raw: String(o.value ?? ''), keeps: o.to === 'self' ? Object.entries(o.state || {}).map(([k, v]) => { const lab = fieldLabels(sourceOf(s.contract)); const val = tankSelector(v, lab) || labelWords(wordsExpr(String(v ?? '')), lab); const nm = lab[k] ? (/^[A-Z]/.test(lab[k]) ? lab[k] : 'the ' + lab[k]) : k; if (lab[k] && val.startsWith(nm + ' minus ')) return `${nm} loses ${val.slice((nm + ' minus ').length)}`; if (lab[k] && val.startsWith(nm + ', minus ')) return `${nm} loses ${val.slice((nm + ', minus ').length)}`; const rw = resultWords(k, 'becomes', v, lab); if (rw) return rw; if (k === 'prop_side' && ['-1', '0 - 1'].includes(String(v).replace(/\s+/g, ' ').trim())) return 'no side is proposed'; const vv = /^(side to move|side that moved last)$/.test(val) ? 'the ' + val : val; return `${nm} becomes ${vv}`; }) : [] })),
    fee: s.fee ? `${kasText(s.fee)} network fee, paid from the coin` : '',
    lockTime: s.lock_time && String(s.lock_time) !== '0' ? (clockLock(s.lock_time) || labelWords(wordsExpr(String(s.lock_time)), fieldLabels(sourceOf(s.contract)))) : '',
  }));
  const coins = (instances || []).filter((i) => i && i.unspent !== false).map((i) => {
    const comp = compiled[i.contract] || {};
    let state;
    try { state = comp.state_fields && i.state_hex ? decodeState(comp.state_fields, i.state_hex) : null; } catch { state = null; }
    return {
      contract: i.contract,
      covenantId: i.covenant_id || '',
      txid: i.txid || '',
      index: Number(i.index || 0),
      address: i.address || '',
      value: String(i.value ?? '0'),
      state: state ? Object.entries(state).map(([k, v]) => stateRow(k, v, comp, enums, tip)) : [],
    };
  });
  const locked = coins.reduce((n, c) => n + BigInt(c.value || '0'), 0n);
  const revisions = (history || []).map((h) => ({
    at: Number(h.at || 0),
    kind: h.event === 'project' ? 'deploy' : h.event === 'site' ? 'ui' : String(h.event || ''),
    rev: h.rev ?? null,
    version: h.version ?? null,
    digest: h.digest || '',
    review: h.event === 'site' ? (Array.isArray(h.flags) && h.flags.length ? 'flagged' : 'passed') : '',
    flags: Array.isArray(h.flags) ? h.flags.map(String) : [],
  }));
  return {
    id: project?.id || '',
    name: rec.name || '',
    summary: rec.summary || '',
    creator: { address: project?.owner_address || '', xonly: project?.owner_xonly || '' },
    revision: project?.revision ?? null,
    createdAt: Number(project?.created_at || 0),
    updatedAt: Number(project?.updated_at || 0),
    digest: project?.digest || '',
    signedMessage: project?.signed_message || '',
    ui: {
      review: project?.ui?.review || 'none',
      version: project?.ui?.version ?? null,
      flags: project?.ui?.flags || [],
      files: Object.entries(rec.ui?.files || {}).map(([name, f]) => ({ name, size: Number(f?.size || 0), sha256: f?.sha256 || '' })),
      digest: rec.ui?.digest || '',
    },
    listed: !!project?.listed_now,
    contracts,
    steps,
    attesters: (rec.attesters || []).map((a) => ({ label: a.label, pubkey: a.pubkey, hash: a.hash === 'sha256' ? 'sha256' : 'blake2b-256', prefix: a.prefix || '', source: a.source_url || '', format: a.format || '', items: a.items_path || '', message: a.message_field || '', signature: a.signature_field || '', proof: !!a.proof })),
    feeVault: rec.fee_vault ? { contract: rec.fee_vault.contract, address: compiled[rec.fee_vault.contract]?.address || '', covenantId: rec.fee_vault.covenant_id || '', plain: !rec.fee_vault.covenant_id } : null,
    roots: (rec.roots || []).map((r) => ({ contract: r.contract, covenantId: r.covenant_id || '', txid: r.txid, index: Number(r.index || 0), stateHex: r.state_hex || '' })),
    coins,
    lockedSompi: locked.toString(),
    revisions,
  };
}

/** The result settings a contract carries (Build's signature rule), in plain words, or null. */
export function resolutionOf(code, ctorRows = []) {
  let r;
  try { r = readResolution(code); } catch { r = null; }
  if (!r) return null;
  const ctor = Object.fromEntries((ctorRows || []).map((a) => [a.name, a.text]));
  let rows;
  try { rows = describeResolution(r.settings, { ctor }); } catch { rows = []; }
  return { matches: !!r.matches, rows: rows.map((row) => ({ ...row, text: plain(row.text) })) };
}

function stateRow(name, v, comp, enums, tip) {
  const f = (comp.state_fields || []).find((x) => x.name === name);
  const kind = f?.type?.kind || '';
  if (kind !== 'int' && kind !== 'bool') return { name, hex: String(v) };
  let text = String(v);
  if (enums[name]?.[text] !== undefined) text = `${text} (${enums[name][text]})`;
  else if (/(?:price|threshold)_e8$/i.test(name)) {
    const price = priceTextE8(text, 2);
    if (price) text = price + ' USD per KAS';
  }
  else if (/_daa$/i.test(name) || (/deadline|until|expir|timeout|lock/i.test(name) && /^\d{9,}$/.test(text) && BigInt(text) < BigInt(LOCKTIME_THRESHOLD))) text = daaText(text, tip);
  else if (/stake|amount|value|pot|pool|fee|price|tank/i.test(name) && /^\d{5,}$/.test(text)) text = `${text} sompi (${kasText(text)})`;
  else if (/base|inc|wait|window|period|dur/i.test(name) && /^\d{2,}$/.test(text) && Number(text) < 1e9) text = `${text} DAA, about ${durationText(text)}`;
  return { name, text };
}

/** The checks anyone's browser runs on the stored compile: hash and address of every script. */
export function scriptChecks(project) {
  const out = {};
  for (const [name, c] of Object.entries(project?.compiled || {})) {
    const hex = String(c?.script_hex || '');
    if (!hex) { out[name] = { hashOk: null, addressOk: null }; continue; }
    const hash = bytesToHex(blake2b32(hexToBytes(hex)));
    out[name] = { hashOk: hash === String(c.script_hash || '').toLowerCase(), addressOk: p2shAddressOf(hash) === c.address, hash };
  }
  return out;
}

/** The lock a root coin must carry on chain: the compiled script, or its prefix, state and suffix. */
export function expectedLock(project, root) {
  const c = project?.compiled?.[root?.contract];
  if (!c?.script_hex) return '';
  const st = String(root?.stateHex || root?.state_hex || '');
  if (st) {
    if (!c.state_len || st.length / 2 !== Number(c.state_len) || !/^[0-9a-f]+$/i.test(st) ||
        typeof c.code_prefix_hex !== 'string' || typeof c.code_suffix_hex !== 'string' ||
        c.script_hex.length !== c.code_prefix_hex.length + st.length + c.code_suffix_hex.length ||
        !c.script_hex.startsWith(c.code_prefix_hex) || !c.script_hex.endsWith(c.code_suffix_hex)) return '';
    return p2shSpkHex(hexToBytes(`${c.code_prefix_hex}${st}${c.code_suffix_hex || ''}`));
  }
  return p2shSpkHex(hexToBytes(c.script_hex));
}

/** A unix time (seconds) as "YYYY-MM-DD HH:MM UTC". */
export function utcText(sec) {
  return eventUtc(sec);
}

// ---- SilverScript highlighting: tokens only, the text stays exactly the creator's source ----
const KW = new Set(['pragma', 'silverscript', 'contract', 'entry', 'function', 'require', 'return', 'if', 'else', 'for', 'constant', 'struct', 'new', 'this', 'tx', 'true', 'false', 'State']);
const TY = new Set(['int', 'bool', 'byte', 'pubkey', 'sig', 'datasig', 'bytes', 'string']);
/** One source line as [{ t: text, c: class or '' }]; joining every t gives the line back. */
export function tokenizeLine(line) {
  const s = String(line ?? '');
  const out = [];
  const push = (t, c) => {
    if (!t) return;
    const last = out[out.length - 1];
    if (!c && last && !last.c) last.t += t; else out.push({ t, c });
  };
  const re = /([A-Za-z_]\w*)|(0x[0-9a-fA-F]+|\d+)|("[^"]*"|'[^']*')|(\/\/.*|\/\*.*)|(\s+)|(.)/g;
  let m;
  while ((m = re.exec(s))) {
    const [t, id, num, str, com] = m;
    let c = '';
    if (id) c = KW.has(id) ? 'kw' : TY.has(id) ? 'ty' : /^(check|validate|blake2b|sha256|OpCheck|readInput)/.test(id) ? 'fn' : '';
    else if (num) c = 'num';
    else if (str) c = 'str';
    else if (com) c = 'com';
    push(t, c);
  }
  return out;
}
