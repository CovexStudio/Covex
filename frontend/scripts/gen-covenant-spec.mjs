#!/usr/bin/env node
// gen-covenant-spec.mjs. Runs before every frontend build.
// When an operator registry is present on the machine, this recompiles the sources named there
// on the pinned silverc, checks them against that registry, and writes public/covenant-spec.
// Programs for events already on the chain are not stored in this repository. A registry beside
// the build supplies those sources. Never fails the build: on any error it keeps the previous
// output and prints why. Holds no key, sends nothing.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { extractSpec, summarize } from '../src/lib/covenantSpec/extract.js';
import { stripSilComments } from '../src/lib/covenantSpec/publicSource.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FE = path.resolve(HERE, '..');
const EVREG = process.env.COVEX_EVENT_REGISTRY || '/srv/covex/event-templates/registry.json';
const CHESSREG = process.env.COVEX_CHESS_REGISTRY || '/srv/covex/chess-tables/registry.json';
const SILVERC = process.env.COVEX_SILVERC || '/usr/local/bin/silverc';
const PIN = '1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f';
const CHESS_SRC = path.join(HERE, 'covenant-sources', 'chess');
const OUT = path.join(FE, 'public', 'covenant-spec');
const SRC_OUT = path.join(FE, 'public', 'covenant-src', 'v');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'covex-spec-'));

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const log = (...a) => console.log('[covenant-spec]', ...a);

function compile(srcPath, ctor) {
  const cp = path.join(TMP, 'ctor.json');
  const op = path.join(TMP, 'out.json');
  fs.writeFileSync(cp, JSON.stringify(ctor));
  execFileSync(SILVERC, [srcPath, '--ctor', cp, '-o', op], { stdio: ['ignore', 'ignore', 'pipe'] });
  const d = JSON.parse(fs.readFileSync(op, 'utf8'));
  const [name, x] = Object.entries(d.contracts)[0];
  const c = x.compiled;
  const bc = Buffer.from(c.bytecode);
  const o = c.state_span ? c.state_span.offset : bc.length;
  const n = c.state_span ? c.state_span.len : 0;
  return {
    contract: name,
    redeem_hex: bc.toString('hex'),
    template_hash: c.template_hash ? Buffer.from(c.template_hash).toString('hex') : '',
    prefix_hex: bc.subarray(0, o).toString('hex'),
    suffix_hex: bc.subarray(o + n).toString('hex'),
    state_len: n,
    entries: x.entries,
    compiler_version: d.compiler_version,
  };
}

/** The registry pin script can be built with other 32 byte constructor values than pin_ctor holds
 * (for example an older event fee vault). When the scripts differ only inside 32 byte windows that
 * hold a pin_ctor bytes value, put the registry's bytes in that slot and recompile; the check then
 * passes only if the whole script is byte for byte equal. */
function reconcileCtor(srcPath, ctor, got, want) {
  if (!want || got.length !== want.length) return null;
  const out = JSON.parse(JSON.stringify(ctor));
  let changed = 0;
  out.forEach((a, i) => {
    if (a?.kind !== 'bytes') return;
    const h = Buffer.from(a.value || a.data || []).toString('hex');
    if (h.length !== 64) return;
    for (let at = got.indexOf(h); at >= 0; at = got.indexOf(h, at + 2)) {
      if (at % 2) continue;
      const w = want.slice(at, at + 64);
      if (w !== h) { const v = [...Buffer.from(w, 'hex')]; out[i] = { ...a, value: v, ...(a.data ? { data: v } : {}) }; changed += 1; break; }
    }
  });
  if (!changed) return null;
  const c = compile(srcPath, out);
  return c.redeem_hex === want ? { c, ctor: out } : null;
}

/** One contract version: source, sha, compile check, spec. */
// visitors read the code only. The published copy is the pinned source with every
// comment taken out, and every compile check below runs on that copy, so a pass proves the file a
// visitor downloads compiles to the script Kaspa holds.
const published = new Set();
function version(origPath, want, role) {
  const original = fs.readFileSync(origPath, 'utf8');
  const text = stripSilComments(original);
  const sha = sha256(Buffer.from(text));
  const srcPath = path.join(TMP, `${sha}-${path.basename(origPath)}`);
  fs.writeFileSync(srcPath, text);
  fs.mkdirSync(SRC_OUT, { recursive: true });
  fs.writeFileSync(path.join(SRC_OUT, `${sha}.sil`), text);
  published.add(`${sha}.sil`);
  const v = { role, file: path.basename(origPath), source_url: `/covenant-src/v/${sha}.sil`, source_sha256: sha, bytes: Buffer.byteLength(text) };
  const checks = [];
  if (want.source_sha256) { const o = sha256(Buffer.from(original)); checks.push({ check: 'compiled from the source the registry pins', ok: want.source_sha256 === o, want: want.source_sha256, got: o }); }
  if (want.ctor) {
    try {
      let c = compile(srcPath, want.ctor);
      v.raw_template_hash = c.template_hash;
      if (want.template_hash && c.template_hash !== want.template_hash && !want.redeem_hex && want.alt_vaults?.length) {
        // per instance pin without a pin script: try the earlier event fee vaults in the vault slot
        const cur = String(want.cur_vault || '');
        for (const alt of want.alt_vaults) {
          const ctor2 = want.ctor.map((a) => (a?.kind === 'bytes' && Buffer.from(a.value || a.data || []).toString('hex') === cur ? { ...a, value: [...Buffer.from(alt, 'hex')], ...(a.data ? { data: [...Buffer.from(alt, 'hex')] } : {}) } : a));
          const c2 = compile(srcPath, ctor2);
          if (c2.template_hash === want.template_hash) { c = c2; v.ctor_note = `the registry pin was built with the earlier event fee vault ${alt.slice(0, 8)}; recompiled with it`; break; }
        }
      }
      if (want.redeem_hex && c.redeem_hex !== want.redeem_hex) {
        const r = reconcileCtor(srcPath, want.ctor, c.redeem_hex, want.redeem_hex);
        if (r) { c = r.c; v.ctor_note = 'the registry pin was built with other 32 byte constructor values than pin_ctor; recompiled with them'; }
      }
      v.contract = c.contract;
      v.compiled_template_hash = c.template_hash;
      v.prefix_hex = c.prefix_hex;
      v.suffix_hex = c.suffix_hex;
      v.state_len = c.state_len;
      v.abi = c.entries;
      v.compiler_version = c.compiler_version;
      if (want.template_hash) checks.push({ check: 'recompiled template hash equals the registry template hash', ok: c.template_hash === want.template_hash, want: want.template_hash, got: c.template_hash });
      if (want.suffix_hex) checks.push({ check: 'recompiled code bytes equal the registry code bytes', ok: c.suffix_hex === want.suffix_hex && (!want.prefix_hex || c.prefix_hex === want.prefix_hex), got: `${c.suffix_hex.length / 2} bytes` });
      if (want.redeem_hex) checks.push({ check: 'recompiled script equals the registry script byte for byte', ok: c.redeem_hex === want.redeem_hex, got: `${c.redeem_hex.length / 2} bytes` });
      if (want.per_instance) { v.per_instance = true; v.pin_redeem_hex = c.redeem_hex; }
    } catch (e) {
      checks.push({ check: 'source compiles on the pinned silverc', ok: false, got: String(e.stderr || e.message).slice(0, 300) });
    }
  }
  v.checks = checks;
  v.verified = checks.length > 0 && checks.every((c) => c.ok) && checks.some((c) => /recompiled/.test(c.check));
  try {
    v.spec = extractSpec(text);
    v.summary = summarize(v.spec);
  } catch (e) {
    v.spec = null;
    v.extract_error = String(e.message || e);
  }
  return v;
}

const pickFee = (f) => (f ? { default_bps: f.default_bps, min_bps: f.min_bps, max_bps: f.max_bps, cap_sompi: f.cap_sompi, owner_pk_hex: f.owner_pk_hex, vault_owner_pk_hex: f.vault_owner_pk_hex, kept_on_draw: f.kept_on_draw, rule: f.rule } : null);

/** Every earlier event fee vault hash of a kind (house listings kept as legacy). */
function vaultCandidates(k) {
  const out = new Set();
  for (const l of [].concat(k.fee?.listing_legacy || [])) if (/^[0-9a-f]{64}$/.test(String(l?.vault_hash_hex || ''))) out.add(l.vault_hash_hex);
  return [...out];
}

function eventKind(k, base) {
  const versions = [];
  const one = (o, legacy) => {
    const src = path.join(base, o.source_file);
    const shared = o.shared_template !== false && !!o.suffix_hex;
    const v = version(src, {
      source_sha256: o.source_sha256,
      ctor: o.pin_ctor,
      template_hash: shared ? o.template_hash : o.pin_template_hash,
      suffix_hex: shared ? o.suffix_hex : '',
      prefix_hex: shared ? o.prefix_hex : '',
      redeem_hex: o.pin_redeem_hex || '',
      per_instance: !shared,
      cur_vault: k.fee?.listing?.vault_hash_hex || '',
      alt_vaults: vaultCandidates(k),
    }, 'main');
    v.template_hash = o.template_hash || null;
    v.pin_template_hash = o.pin_template_hash || null;
    v.legacy = !!legacy;
    v.create_closed = !!(o.create_closed || legacy);
    v.note = o.legacy_note || o.pool_note || '';
    v.registry_entries = o.entries || null;
    v.state_fields = (o.state_fields || []).map((f) => f.name);
    v.public_ctor = o.public_ctor || null;
    v.phases = o.phases || null;
    return v;
  };
  versions.push(one(k, false));
  for (const l of k.legacy || []) versions.push(one({ ...l, kind: k.kind }, true));
  const linked = [];
  if (k.receipt?.source_file) {
    // The receipt commits to its event's template: fill the event_param slot with the pin event template.
    const rsrc = path.join(base, k.receipt.source_file);
    const rctor = JSON.parse(JSON.stringify(k.receipt.pin_ctor || []));
    let receiptTarget = k.pin_receipt_template_for_pin_event || '';
    try {
      const names = extractSpec(fs.readFileSync(rsrc, 'utf8')).params.map((x) => x.name);
      const at = names.indexOf(k.receipt.event_param);
      // targets: the registry receipt pin, and the receipt code id the event itself commits to
      const evNames = (k.ctor_params || []).map((x) => x.name);
      const ri = evNames.indexOf('init_receipt_template');
      const committed = ri >= 0 ? Buffer.from(k.pin_ctor?.[ri]?.value || []).toString('hex') : '';
      const targets = [k.pin_receipt_template_for_pin_event, /^0+$/.test(committed) ? '' : committed].filter(Boolean);
      const cands = [versions[0].pin_template_hash || versions[0].template_hash, versions[0].raw_template_hash, versions[0].compiled_template_hash].filter(Boolean);
      const tries = [rctor, ...[...new Set(cands)].map((evTh) => { const bytes = [...Buffer.from(evTh, 'hex')]; return rctor.map((a, i) => (i === at ? { ...a, value: bytes, data: bytes } : a)); })];
      let best = at >= 0 ? tries[1] || rctor : rctor;
      receiptTarget = targets[0] || '';
      outer: for (const tc of tries) {
        let th = '';
        try { th = compile(rsrc, tc).template_hash; } catch { continue; }
        for (const t of targets) if (th === t) { best = tc; receiptTarget = t; break outer; }
      }
      rctor.splice(0, rctor.length, ...best);
    } catch { /* compile check below reports it */ }
    linked.push(version(rsrc, { source_sha256: k.receipt.source_sha256, ctor: rctor, template_hash: receiptTarget }, 'receipt'));
  }
  if (k.fee?.vault_redeem_hex) {
    const vs = path.join(base, 'sources', 'fee_vault.sil');
    if (fs.existsSync(vs)) linked.push(version(vs, { source_sha256: k.fee.vault_source_sha256, ctor: [{ kind: 'bytes', value: [...Buffer.from(k.fee.vault_owner_pk_hex, 'hex')] }], redeem_hex: k.fee.vault_redeem_hex }, 'fee vault'));
  }
  return { kind: k.kind, title: k.title, contract: k.contract, create_closed: !!k.create_closed, shared_template: k.shared_template !== false, fee: pickFee(k.fee), join_entry: k.join_entry, move_entries: k.move_entries, seat_rule: k.seat?.rule || '', pools: k.pools || null, versions, linked };
}

function chessKind(reg) {
  const versions = [];
  const routeCache = {};
  for (const t of reg.tables || []) {
    const b = (hex) => ({ kind: 'bytes', value: [...Buffer.from(hex, 'hex')] });
    const z = (n) => b('00'.repeat(n));
    const open = t.open;
    const openCtor = [{ kind: 'int', value: t.clock_initial }, b(t.mux.template_hash), b(t.route_templates_hex), z(32), z(32), { kind: 'int', value: 50000000 }, { kind: 'int', value: 200 }, z(32), z(32), z(32)];
    const v = version(path.join(CHESS_SRC, 'chess_open.sil'), { source_sha256: open.source_sha256, ctor: openCtor, template_hash: t.template_hash, suffix_hex: open.suffix_hex, prefix_hex: open.prefix_hex }, 'main');
    v.template_hash = t.template_hash;
    v.legacy = t.listed === false;
    v.create_closed = t.listed === false;
    v.table = { name: t.name, clock_initial: t.clock_initial, clock_mode: t.clock_mode, deposit_rule: t.deposit_rule, seat: t.seat, listed_note: t.listed_note };
    v.fee = pickFee(t.fee);
    const linked = [];
    const ctorOf = (n) => JSON.parse(fs.readFileSync(path.join(CHESS_SRC, `${n}.ctor.json`), 'utf8'));
    const mk = (m, fileIn, role) => {
      let file = fileIn;
      const key = `${file}:${m.template_hash}`;
      // pick the source file whose sha256 the registry pins (chess_mux.sil, chess_mux_v7.sil, ...)
      const stem = file.replace(/\.sil$/, '');
      const alt = fs.readdirSync(CHESS_SRC).filter((f) => f.startsWith(stem) && f.endsWith('.sil')).find((f) => sha256(fs.readFileSync(path.join(CHESS_SRC, f))) === m.source_sha256);
      if (alt) file = alt;
      if (!routeCache[key]) routeCache[key] = version(path.join(CHESS_SRC, file), { source_sha256: m.source_sha256, ctor: ctorOf(stem), template_hash: m.template_hash, suffix_hex: m.suffix_hex, prefix_hex: m.prefix_hex }, role);
      return { ...routeCache[key], role, template_hash: m.template_hash };
    };
    linked.push(mk(t.mux, 'chess_mux.sil', 'router (ChessMux)'));
    for (const r of t.routes || []) linked.push(mk(r, `chess_${r.role}.sil`, `move worker: ${r.role}`));
    v.linked = linked;
    versions.push(v);
  }
  return { kind: 'chess', title: 'Kaspa Chess', contract: 'ChessOpen', shared_template: true, fee: pickFee(reg.tables?.[0]?.fee), versions, linked: [] };
}

/* *: the EventListing coin and the listing fee vault every published event uses, checked
 * byte for byte against a house listing in the registry. Third party events are verified by the
 * backend gate against their own coin and served at /api/events/listing/<id>/source. */
function listingBlock(reg, base) {
  const house = (reg.kinds || []).flatMap((k) => [k.fee?.listing, ...(k.fee?.listing_legacy || [])]).find((l) => l?.v === 8 && l?.listing_open_redeem_hex && l?.vault_redeem_hex && l?.listing_closed_hash_hex);
  if (!house) return null;
  const b = (hex) => ({ kind: 'bytes', value: [...Buffer.from(hex, 'hex')] });
  const i = (n) => ({ kind: 'int', value: Number(n) });
  const out = { kind: '_listing', title: 'Event listing', contract: 'EventListing', shared_template: false, versions: [], linked: [] };
  if (reg.event_listing?.source_file) {
    const v = version(path.join(base, reg.event_listing.source_file), { source_sha256: reg.event_listing.source_sha256, ctor: [b(house.owner_pk_hex), b(house.listing_id_hex), i(house.fee_bps), i(0)], redeem_hex: house.listing_open_redeem_hex, per_instance: true }, 'main');
    v.rule = reg.event_listing.rule || '';
    v.listing_ctor = ['owner_pk', 'listing_id', 'fee_bps', 'phase 0 open'];
    out.versions.push(v);
  }
  if (reg.listing_vault?.source_file && house.listing_cid_hex && house.listing_closed_hash_hex) {
    const v = version(path.join(base, reg.listing_vault.source_file), { source_sha256: reg.listing_vault.source_sha256, ctor: [b(house.owner_pk_hex), b(house.listing_id_hex), i(house.fee_bps), b(house.listing_cid_hex), b(house.listing_closed_hash_hex)], redeem_hex: house.vault_redeem_hex }, 'event fee vault');
    v.rule = reg.listing_vault.rule || '';
    out.linked.push(v);
  }
  return out.versions.length ? out : null;
}

/* * v9: a kind whose house listing is an EventListing v9. Kaspa itself enforces the
 * original creator fee there: the listing coin checks every game start (game script, fee vault of
 * the original creator, fee). One block per kind, checked byte for byte like the v8 block. */
function listingV9Blocks(reg, base) {
  const out = [];
  const b = (hex) => ({ kind: 'bytes', value: [...Buffer.from(hex, 'hex')] });
  const i = (n) => ({ kind: 'int', value: Number(n) });
  for (const k of reg.kinds || []) {
    const l = k.fee?.listing;
    const file = reg.event_listing_v9?.source_files?.[k.kind];
    if (l?.v !== 9 || !file) continue;
    const blk = { kind: `_listing_${k.kind}`, title: 'Event listing', contract: 'EventListing', shared_template: false, enforced: true, listing_cid_hex: l.listing_cid_hex, listing_id_hex: l.listing_id_hex, versions: [], linked: [] };
    const v = version(path.join(base, file), { source_sha256: reg.event_listing_v9.source_sha256?.[k.kind], ctor: [b(l.owner_pk_hex), b(l.listing_id_hex), i(l.fee_bps), i(0)], redeem_hex: l.listing_open_redeem_hex, per_instance: true }, 'main');
    v.rule = reg.event_listing_v9.rule || '';
    v.listing_ctor = ['owner_pk', 'listing_id', 'fee_bps', 'phase 0 open'];
    blk.versions.push(v);
    if (reg.listing_vault_v9?.source_file) {
      const fv = version(path.join(base, reg.listing_vault_v9.source_file), { source_sha256: reg.listing_vault_v9.source_sha256, ctor: [b(l.owner_pk_hex), b(l.listing_id_hex), i(l.fee_bps), b(l.listing_cid_hex)], redeem_hex: l.vault_redeem_hex }, 'event fee vault');
      fv.rule = reg.listing_vault_v9.rule || '';
      blk.linked.push(fv);
    }
    out.push(blk);
  }
  return out;
}

function main() {
  if (!fs.existsSync(SILVERC) || sha256(fs.readFileSync(SILVERC)) !== PIN) { log('silverc missing or not the pinned build, keeping previous output'); return; }
  const kinds = [];
  if (fs.existsSync(EVREG)) {
    const reg = JSON.parse(fs.readFileSync(EVREG, 'utf8'));
    const base = path.dirname(EVREG);
    for (const k of reg.kinds || []) {
      try { kinds.push(eventKind(k, base)); } catch (e) { log('kind', k.kind, 'failed:', e.message); }
    }
    try { const lb = listingBlock(reg, base); if (lb) kinds.push(lb); } catch (e) { log('listing failed:', e.message); }
    try { kinds.push(...listingV9Blocks(reg, base)); } catch (e) { log('listing v9 failed:', e.message); }
  } else log('no event registry at', EVREG);
  if (fs.existsSync(CHESSREG)) {
    if (!fs.existsSync(path.join(CHESS_SRC, 'chess_open.sil'))) {
      log('chess program sources are not in this repository');
    } else {
      try { kinds.push(chessKind(JSON.parse(fs.readFileSync(CHESSREG, 'utf8')))); } catch (e) { log('chess failed:', e.message); }
    }
  }
  if (!kinds.length) { log('nothing extracted, keeping previous output'); return; }
  fs.mkdirSync(OUT, { recursive: true });
  const index = { schema: 'covex-covenant-spec-index/1', generated_at: new Date().toISOString(), silverc_sha256: PIN, kinds: {}, by_template: {} };
  for (const k of kinds) {
    const body = { schema: 'covex-covenant-spec-kind/1', generated_at: index.generated_at, silverc_sha256: PIN, ...k };
    fs.writeFileSync(path.join(OUT, `${k.kind}.json`), JSON.stringify(cleanDev(body)));
    index.kinds[k.kind] = { file: `/covenant-spec/${k.kind}.json`, title: k.title, contract: k.contract, versions: k.versions.map((v) => ({ template_hash: v.template_hash || v.pin_template_hash, legacy: v.legacy, verified: v.verified })) };
    for (const v of k.versions) if (v.template_hash) index.by_template[v.template_hash] = k.kind;
    log(k.kind, k.versions.map((v) => `${(v.template_hash || v.pin_template_hash || 'per-instance').slice(0, 8)}${v.legacy ? ' legacy' : ''} ${v.verified ? 'VERIFIED' : 'UNVERIFIED'} entries=${v.spec?.entries?.length ?? 0}`).join(', '), '| linked', [...k.linked, ...k.versions.flatMap((v) => v.linked || [])].map((l) => `${l.role}:${l.verified ? 'ok' : 'NO'}`).join(' '));
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(cleanDev(index), null, 1));
}

// Registry notes carry the owner's request ids and batch names. Visitors get
// the rule itself, never the history of how it was asked for.
function cleanText(t) {
  return t
    .replace(/\s*\((?:owner|via) [^()]*\)/gi, '')
    .replace(/\b(?:owner\s+)?p?t\d+u\b[^:.;]*:\s*/gi, '')
    .replace(/\bbatch v\d+:\s*/gi, '')
    .replace(/\b(?:grokbot\d*|covexx|covexbot\d*|covexstudio)\b[^.;]*[.;]?\s*/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
function cleanDev(v, key = '') {
  if (typeof v === 'string') return /url|sha|hash|hex|file|^source$/i.test(key) ? v : cleanText(v);
  if (Array.isArray(v)) return v.map((x) => cleanDev(x, key));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cleanDev(x, k)]));
  return v;
}

// Drop every earlier published copy no spec names any more (older copies still carried comments).
function prune() {
  // A clean checkout can have neither the deployment registry nor any earlier
  // output. Leave the optional source collection alone when nothing was built.
  if (!published.size || !fs.existsSync(OUT) || !fs.existsSync(SRC_OUT)) return;
  const named = new Set();
  for (const f of fs.readdirSync(OUT).filter((x) => x.endsWith('.json'))) {
    for (const m of fs.readFileSync(path.join(OUT, f), 'utf8').matchAll(/\/covenant-src\/v\/([0-9a-f]{64}\.sil)/g)) named.add(m[1]);
  }
  if (!published.size || [...named].some((n) => !published.has(n))) { log('prune skipped: a spec names a copy this run did not write'); return; }
  for (const f of fs.readdirSync(SRC_OUT)) if (f.endsWith('.sil') && !named.has(f)) fs.rmSync(path.join(SRC_OUT, f));
}

try { main(); prune(); } catch (e) { log('error, keeping previous output:', e.message); }
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
