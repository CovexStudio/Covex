// CovenantDetails.jsx (, 2026-11-26). The Details panel of every covenant
// site and instance. It renders only from /covenant-spec/<kind>.json (written at build time by
// scripts/gen-covenant-spec.mjs from the SilverScript source, recompiled on the pinned silverc and
// matched to the registry) and from the chain (the listing row, the public Kaspa API). No line of
// it is typed by hand: the only free text is the author's comments inside the source.
import { useEffect, useMemo, useState } from 'react';
import { blake2b } from '@noble/hashes/blake2b';
import { apiUrl } from '../../lib/apiBase';
import { dropUnbackedOwnerClaim, durationOfDaa, extractSpec, humanName, kasOfSompi, noDash, summarize, visitorWords } from '../../lib/covenantSpec/extract.js';
import { formatDaaDeadline, observeDaa, tickDaa } from '../../lib/daa.js';
import { ChainId } from '../ChainId.jsx';
import { keyHex } from '../../lib/keyHex.js';
import { matchLegacyVersion } from '../../lib/legacySourceMatch.js';
import CompiledCode, { SILVERC_PIN } from './CompiledCode.jsx';
import { stripComments } from '../../lib/platform/stripComments.js';
import './covenantDetails.css';
import PublishedSource from './PublishedSource.jsx';

const EXPLORER_TX = 'https://explorer.kaspa.org/txs/';
const EXPLORER_ADDR = 'https://explorer.kaspa.org/addresses/';
const KASPA_API = 'https://api.kaspa.org';

// Owner rule: never say "template" to visitors. Kaspa's own builtin names and some field names in
// the sources contain it, so the panel shows that word as "code"; the hash check, copy and
// download always use the exact source file.
const noTpl = (v) => (typeof v === 'string' ? v.replace(/TEMPLATE/g, 'CODE').replace(/Template/g, 'Code').replace(/template/g, 'code') : v);
const noTplDeep = (v) => (Array.isArray(v) ? v.map(noTplDeep) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, /url|sha|hash|hex|file/i.test(k) ? x : noTplDeep(x)])) : noTpl(v));
const hn = (k) => noTpl(humanName(k));

const specCache = new Map();
export function useCovenantSpec(kind) {
  const [state, setState] = useState({ spec: specCache.get(kind) || null, error: '' });
  useEffect(() => {
    if (!kind) return undefined;
    if (specCache.has(kind)) { setState({ spec: specCache.get(kind), error: '' }); return undefined; }
    let dead = false;
    fetch(`/covenant-spec/${encodeURIComponent(kind)}.json`, { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('missing'))))
      .then((j0) => { const j = noTplDeep(j0); specCache.set(kind, j); if (!dead) setState({ spec: j, error: '' }); })
      .catch(() => { if (!dead) setState({ spec: null, error: 'The spec for this covenant is not generated yet. It is written from the source on the next Covex release.' }); });
    return () => { dead = true; };
  }, [kind]);
  return state;
}

const hexToBytes = (h) => { const s = String(h || ''); const o = new Uint8Array(s.length / 2); for (let i = 0; i < o.length; i += 1) o[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16); return o; };
const bytesToHex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
export function p2shOf(redeemHex) { return `aa20${bytesToHex(blake2b(hexToBytes(redeemHex), { dkLen: 32 }))}87`; }
const short = (s, a = 10, b = 8) => { const t = String(s || ''); return t.length > a + b + 3 ? `${t.slice(0, a)}...${t.slice(-b)}` : t; };
const isHex64 = (v) => /^[0-9a-f]{64}$/i.test(String(v || ''));

/** Which compiled contract (main or linked) the coin's script is, by its code bytes. */
function matchContract(versions, redeemHex) {
  const r = String(redeemHex || '').toLowerCase();
  if (!r) return null;
  for (const v of versions) {
    for (const c of [v, ...(v.linked || [])]) {
      if (c.suffix_hex && c.prefix_hex !== undefined && r.startsWith(c.prefix_hex) && r.endsWith(c.suffix_hex) && (!c.state_len || r.length / 2 === c.prefix_hex.length / 2 + c.state_len + c.suffix_hex.length / 2)) return { version: v, contract: c, how: 'code' };
    }
  }
  return null;
}

// a legacy (v8) coin compiles its values into its code, so it is proven by compiling the
// legacy source with the event's own values and comparing with the lock the genesis holds on chain.
const legacyChecks = new Map();
function useLegacyMatch(row, versions, matched, silvercSha) {
  const key = row && !matched && versions.some((v) => v.legacy) ? `${row.kind || ''}:${row.covenant_id || row.genesis_tx_id || ''}` : '';
  const [st, setSt] = useState({ key: '', loading: false, version: null });
  useEffect(() => {
    if (!key) return undefined;
    let dead = false;
    if (!legacyChecks.has(key)) {
      legacyChecks.set(key, matchLegacyVersion({
        row,
        versions,
        fetchText: async (u) => { const r = await fetch(u, { cache: 'no-cache' }); if (!r.ok) throw new Error('source'); return r.text(); },
        compile: async (source, args) => {
          const r = await fetch(apiUrl('/compile'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source, constructor_args: args, language: 'silverscript' }) });
          const j = await r.json().catch(() => ({}));
          if (!r.ok || !j.success) throw new Error('compile');
          if (silvercSha && j.compiler_sha256 && String(j.compiler_sha256).toLowerCase() !== String(silvercSha).toLowerCase()) throw new Error('compiler');
          return j.p2sh_script_hex;
        },
        genesisScripts: async () => {
          const r = await fetch(`${KASPA_API}/transactions/${encodeURIComponent(row.genesis_tx_id)}?inputs=false&outputs=true`, { headers: { accept: 'application/json' } });
          if (!r.ok) throw new Error('genesis');
          const t = await r.json();
          return (t.outputs || []).map((o) => String(o.script_public_key || ''));
        },
      }).then((v) => { if (!v) legacyChecks.delete(key); return v; }));
    }
    setSt({ key, loading: true, version: null });
    legacyChecks.get(key).then((v) => { if (!dead) setSt({ key, loading: false, version: v }); });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return key && st.key === key ? st : { key, loading: !!key, version: null };
}

function useCoinCheck(row) {
  const coin = row?.current_coin || {};
  const redeem = row?.redeem_hex || coin.redeem_hex || '';
  const [st, setSt] = useState({ loading: false, onchain: '', error: '' });
  useEffect(() => {
    if (!coin.tx_id) return undefined;
    let dead = false;
    setSt({ loading: true, onchain: '', error: '' });
    fetch(`${KASPA_API}/transactions/${encodeURIComponent(coin.tx_id)}?inputs=false&outputs=true`, { headers: { accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('The Kaspa API has not returned this transaction yet.'))))
      .then((t) => {
        const out = (t.outputs || []).find((o) => Number(o.index ?? -1) === Number(coin.index || 0)) || (t.outputs || [])[Number(coin.index || 0)];
        if (!dead) setSt({ loading: false, onchain: String(out?.script_public_key || ''), amount: Number(out?.amount || 0), error: '' });
      })
      .catch((e) => { if (!dead) setSt({ loading: false, onchain: '', error: String(e.message || e) }); });
    return () => { dead = true; };
  }, [coin.tx_id, coin.index]);
  const computed = redeem ? p2shOf(redeem) : '';
  return { ...st, computed, match: !!(computed && st.onchain && st.onchain.toLowerCase() === computed) };
}

function useHistory(row) {
  const start = row?.current_coin?.tx_id;
  const genesis = row?.genesis_tx_id;
  const [st, setSt] = useState({ loading: false, hops: [], error: '' });
  useEffect(() => {
    if (!start) return undefined;
    let dead = false;
    (async () => {
      const hops = [];
      let tx = start;
      setSt({ loading: true, hops, error: '' });
      try {
        for (let n = 0; n < 60 && tx; n += 1) {
          const r = await fetch(`${KASPA_API}/transactions/${encodeURIComponent(tx)}?inputs=true&outputs=true&resolve_previous_outpoints=no`, { headers: { accept: 'application/json' } });
          if (!r.ok) throw new Error('The Kaspa API did not return a transaction yet.');
          const t = await r.json();
          const outs = Array.isArray(t.outputs) ? t.outputs : [];
          hops.push({ tx_id: tx, time: Number(t.block_time) || null, value: Number(outs[0]?.amount || 0), outputs: outs.length, inputs: (t.inputs || []).length, mass: t.mass, payouts: outs.slice(1).map((o) => ({ amount: Number(o.amount || 0), address: o.script_public_key_address || '' })) });
          if (dead) return;
          setSt({ loading: true, hops: hops.slice(), error: '' });
          if (tx === genesis) break;
          const prev = t.inputs?.[0]?.previous_outpoint_hash;
          tx = prev && prev !== tx ? prev : null;
        }
        if (!dead) setSt({ loading: false, hops, error: '' });
      } catch (e) { if (!dead) setSt({ loading: false, hops, error: String(e.message || e) }); }
    })();
    return () => { dead = true; };
  }, [start, genesis]);
  return st;
}

// ---- small pieces ---------------------------------------------------------------------------

// ----: network clock, event listing source ----------------------------------------------

let daaNowCache = null;
/** The current virtual DAA score from the public Kaspa API, to turn deadlines into a UTC estimate. */
function useDaaNow() {
  const [d, setD] = useState(daaNowCache);
  useEffect(() => {
    if (daaNowCache && Date.now() - daaNowCache.at < 60000) return undefined;
    let dead = false;
    fetch(`${KASPA_API}/info/blockdag`).then((r) => (r.ok ? r.json() : null)).then((j) => {
      const v = Number(j?.virtualDaaScore);
      if (!dead && Number.isFinite(v) && v > 0) { daaNowCache = { daa: v, at: Date.now() }; observeDaa(v, daaNowCache.at); setD(daaNowCache); }
    }).catch(() => {});
    return () => { dead = true; };
  }, []);
  return d;
}
/** "DAA score 123, about 26 Nov 2026, 14:05 UTC" with the same measured rate as every countdown (lib/daa.js). */
export function daaUtc(v, now) {
  const n = Number(v);
  if (!Number.isFinite(n) || !now?.daa) return `DAA score ${n.toLocaleString('en-US')}`;
  const cur = tickDaa(now.daa, now.at, Date.now()) || now.daa;
  const r = formatDaaDeadline(n, cur, Date.now());
  return r.utc ? `${r.daa}, ${n <= cur ? `passed, ${r.utc}` : r.utc}` : r.daa;
}
const isDeadlineName = (k) => /deadline|expir|_daa$|until|end_at|ends_at|close_at|timeout_at|lock_until/i.test(String(k));

let listingsCache = null;
function useEventListing(row, siteKind) {
  const [hit, setHit] = useState(null);
  useEffect(() => {
    let dead = false;
    const q = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('event') : null;
    const vals = new Set(Object.values({ ...(row?.ctor_values || {}), ...(row?.state || {}) }).map((v) => String(v).toLowerCase()).filter((v) => /^[0-9a-f]{64}$/.test(v)));
    for (const k of ['listing_id_hex', 'event_listing_id', 'event_vault_hash_hex', 'fee_vault_hash_hex', 'vault_hash_hex']) if (row?.[k]) vals.add(String(row[k]).toLowerCase());
    if (!q && !vals.size) return undefined;
    (listingsCache || (listingsCache = fetch(apiUrl('/events/listings')).then((r) => (r.ok ? r.json() : { listings: [] })).catch(() => ({ listings: [] }))))
      .then((j) => {
        const ls = j?.listings || [];
        const l = (q && ls.find((x) => x.listing_id_hex === String(q).toLowerCase())) || ls.find((x) => vals.has(x.vault_hash_hex) || vals.has(x.listing_id_hex));
        if (!dead && l && (!siteKind || !l.kind || l.kind === siteKind || String(l.kind).startsWith(`${siteKind}:`) || String(siteKind).startsWith('chess'))) setHit(l);
      });
    return () => { dead = true; };
  }, [row, siteKind]);
  return hit;
}

function useListingSource(l) {
  const [s, setS] = useState(null);
  useEffect(() => {
    if (!l || l.house) { setS(null); return undefined; }
    let dead = false;
    fetch(apiUrl(`/events/listing/${l.listing_id_hex}/source`)).then((r) => r.json()).then((j) => { if (!dead) setS(j); }).catch(() => { if (!dead) setS({ verified: false, note: 'The event source could not be read.' }); });
    return () => { dead = true; };
  }, [l]);
  return s;
}


// a non-game kind (switch, raffle, price, pool, guess) never reads game words, even where the shared
// EventListing source and its comments say "game". Display only; the source and its hash are untouched.
const GAME_LISTING_KINDS = new Set(['tic_match', 'connect4', 'checkers', 'chess']);
function neutralWords(kind, text) {
  const k = String(kind || '');
  if (!k || GAME_LISTING_KINDS.has(k) || k.startsWith('chess')) return text;
  const one = k === 'dead_switch' ? 'switch' : 'event';
  const many = k === 'dead_switch' ? 'switches' : 'events';
  return String(text)
    .replace(/\bGames\b/g, many[0].toUpperCase() + many.slice(1)).replace(/\bgames\b/g, many)
    .replace(/\bGame\b/g, one[0].toUpperCase() + one.slice(1)).replace(/\bgame\b/g, one)
    .replace(/\bGAME\b/g, one.toUpperCase());
}

function EventListingSection({ listing, keyValues }) {
  const src = useListingSource(listing);
  const { spec: v8house } = useCovenantSpec(listing?.house ? '_listing' : '');
  // v9: the house listing of this kind may be an EventListing v9 that Kaspa checks at every game start.
  const { spec: v9house } = useCovenantSpec(listing?.house && listing?.kind ? `_listing_${listing.kind}` : '');
  const enforced = !!(v9house?.enforced && listing?.listing_cid_hex && v9house.listing_cid_hex === listing.listing_cid_hex);
  const house = enforced ? v9house : v8house;
  const [focus, setFocus] = useState(0);
  if (!listing) return null;
  const third = !listing.house;
  const text = third && src?.verified ? src.source : '';
  let spec = null;
  try { spec = text ? extractSpec(text) : null; } catch { spec = null; }
  const c = third
    ? (src?.verified ? { file: 'event_listing.sil', inline: text, source_sha256: src.source_sha256, source_url: `data:text/plain;charset=utf-8,${encodeURIComponent(text)}`, bytes: new TextEncoder().encode(text).length } : null)
    : house?.versions?.[0] || null;
  const shownSpec = third ? spec : c?.spec;
  return (
    <Section id="event" title={third ? 'This event: creator source' : 'This event'}>
      <div className="cd-badges">
        {third ? <Badge ok={!!src?.verified}>{src == null ? 'Checking the source' : src.verified ? 'Verified source' : 'Source not verified'}</Badge> : <Badge ok={!!c?.verified}>{c?.verified ? 'Verified source' : 'Source not verified'}</Badge>}
        <Badge tone="key">{third ? 'Published by its creator' : 'House event'}</Badge>
        {listing.status ? <Badge tone={listing.status === 'open' ? 'open' : 'legacy'}>{listing.status === 'open' ? 'Open on chain' : `Listing ${listing.status}`}</Badge> : null}
      </div>
      <KV rows={[
        listing.title ? ['event', listing.title] : null,
        ['listing id', <span key="l" className="cd-mono cd-break">{short(listing.listing_id_hex, 12, 8)}<Copy text={listing.listing_id_hex} /></span>],
        ['event fee', `${Number(listing.fee_bps) / 100}% (${listing.fee_bps} basis points), set once at publish`],
        ['creator key', <span key="o" className="cd-mono cd-break">{short(listing.owner_pk_hex, 12, 8)}<Copy text={listing.owner_pk_hex} /></span>, 'only this key can close the event or withdraw its fees'],
        enforced ? ['fee enforced by', neutralWords(listing.kind, 'Kaspa: this listing coin checks every game start and refuses a game that pays another fee vault or another fee')] : null,
        listing.listing_cid_hex ? ['listing covenant id', <span key="c" className="cd-mono cd-break">{short(listing.listing_cid_hex, 12, 8)}<Copy text={listing.listing_cid_hex} /></span>] : null,
        listing.listing_address ? ['listing coin', <a key="a" className="cd-mono cd-link cd-break" href={`${EXPLORER_ADDR}${listing.listing_address}`} target="_blank" rel="noreferrer">{short(listing.listing_address, 16, 8)}</a>] : null,
        listing.vault_address ? ['event fee vault', <a key="v" className="cd-mono cd-link cd-break" href={`${EXPLORER_ADDR}${listing.vault_address}`} target="_blank" rel="noreferrer">{short(listing.vault_address, 16, 8)}</a>] : null,
        third && src?.verified ? ['source sha256', <span key="s" className="cd-mono cd-break">{short(src.source_sha256, 12, 8)}<Copy text={src.source_sha256} /></span>] : null,
        third && src?.verified ? ['compiled on', <span key="p" className="cd-mono">silverc {String(src.compiler_sha256).slice(0, 8)}</span>, 'the pinned compiler'] : null,
        third && src?.verified ? ['lock on chain', <span key="k" className="cd-mono cd-break">{short(src.script_public_key_hex, 12, 8)}</span>, 'aa20 + blake2b(compiled script) + 87'] : null,
      ]} />
      {third ? (
        <div className="cd-proof">
          <p className="cd-label">Proof</p>
          {src?.verified ? <p className="cd-good">{noDash(`The creator's SilverScript source, ${src.proof}. The event was listed only after this check passed.`)}</p> : <p className="cd-bad">{src?.note || 'Reading the event source...'}</p>}
        </div>
      ) : null}
      {c ? <LazyDetails summary={<>Event listing source <span className="cd-mono">{c.file}</span></>}><SourceBlock c={c} focusLine={focus} /></LazyDetails> : null}
    </Section>
  );
}

function Section({ id, title, children, open = true, count }) {
  return (
    <details className="cd-sec" open={open} id={id ? `cd-${id}` : undefined}>
      <summary><span className="cd-prompt" aria-hidden="true">$</span>{title}{count != null ? <em className="cd-count">{count}</em> : null}</summary>
      <div className="cd-sec-body">{children}</div>
    </details>
  );
}

function KV({ rows }) {
  return (
    <dl className="cd-kv">
      {rows.filter(Boolean).map(([k, v, extra]) => (
        <div key={k} className="cd-kv-row"><dt>{k}</dt><dd>{v}{extra ? <span className="cd-dim"> {extra}</span> : null}</dd></div>
      ))}
    </dl>
  );
}

function Copy({ text }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="cd-copy" onClick={() => navigator.clipboard?.writeText(String(text || '')).then(() => { setDone(true); setTimeout(() => setDone(false), 1200); }).catch(() => {})}>{done ? 'copied' : 'copy'}</button>;
}

function Badge({ ok, children, tone }) {
  return <span className={`cd-badge ${tone ? `cd-badge-${tone}` : ok ? 'cd-badge-ok' : 'cd-badge-warn'}`}>{children}</span>;
}

const KW = new Set(['pragma', 'silverscript', 'contract', 'entry', 'function', 'require', 'return', 'if', 'else', 'constant', 'struct', 'new', 'this', 'tx', 'true', 'false', 'State']);
const TY = new Set(['int', 'bool', 'byte', 'pubkey', 'sig', 'datasig', 'bytes']);
function highlight(line) {
  const out = [];
  const ci = line.indexOf('//');
  const code = ci >= 0 ? line.slice(0, ci) : line;
  const re = /([A-Za-z_]\w*)|(0x[0-9a-fA-F]+|\d+)|("[^"]*")|(\s+)|(.)/g;
  let m;
  let k = 0;
  while ((m = re.exec(code))) {
    const [t, id, num, str] = m;
    if (id) out.push(<span key={k} className={KW.has(id) ? 'cd-hl-kw' : TY.has(id) ? 'cd-hl-ty' : /^Op[A-Z]|^check|^validate|^blake2b|^readInput/.test(id) ? 'cd-hl-fn' : undefined}>{t}</span>);
    else if (num) out.push(<span key={k} className="cd-hl-num">{t}</span>);
    else if (str) out.push(<span key={k} className="cd-hl-str">{t}</span>);
    else out.push(t);
    k += 1;
  }
  if (ci >= 0) out.push(<span key="c" className="cd-hl-com">{visitorWords(line.slice(ci))}</span>);
  return out;
}

function SourceBlock({ c, focusLine }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const [sha, setSha] = useState('');
  useEffect(() => {
    let dead = false;
    setText(''); setErr(''); setSha('');
    (c.inline != null ? Promise.resolve(c.inline) : fetch(c.source_url, { cache: 'force-cache' })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error('missing')))))
      .then(async (t) => {
        if (dead) return;
        setText(t);
        if (globalThis.crypto?.subtle) {
          const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
          if (!dead) setSha(bytesToHex(new Uint8Array(d)));
        }
      })
      .catch(() => { if (!dead) setErr('The source file could not be read.'); });
    return () => { dead = true; };
  }, [c.source_url, c.inline]);
  useEffect(() => {
    if (!focusLine || !text) return;
    document.getElementById(`cd-l-${c.source_sha256.slice(0, 8)}-${focusLine}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [focusLine, text, c.source_sha256]);
  // No comment shows on Details. The hash check above compares the file as read;
  // the code shown, copied and downloaded is that file without its comments.
  const shown = text ? stripComments(text) : '';
  const [dl, setDl] = useState('');
  useEffect(() => {
    if (!shown) { setDl(''); return undefined; }
    const url = URL.createObjectURL(new Blob([shown], { type: 'text/plain;charset=utf-8' }));
    setDl(url);
    return () => URL.revokeObjectURL(url);
  }, [shown]);
  const lines = shown ? shown.replace(/\n$/, '').split('\n') : [];
  return (
    <div className="cd-src">
      <div className="cd-src-head">
        <span className="cd-mono">{c.file}</span>
        <span className="cd-dim cd-mono">{c.bytes?.toLocaleString('en-US')} bytes, sha256 {short(c.source_sha256, 12, 6)}</span>
        {sha ? <Badge ok={sha === c.source_sha256}>{sha === c.source_sha256 ? 'file hash matches' : 'file hash differs'}</Badge> : null}
        {c.source_url && dl ? <a className="cd-link" href={dl} download={c.file}>download .sil</a> : null}
        <Copy text={shown} />
      </div>
      {err ? <p className="cd-dim">{err}</p> : (
        <pre className="cd-code" tabIndex={0} aria-label={`${c.file} source`}>
          {lines.map((l, i) => (
            <span key={i} id={`cd-l-${c.source_sha256.slice(0, 8)}-${i + 1}`} className={`cd-line${focusLine === i + 1 ? ' cd-line-on' : ''}`}><span className="cd-ln">{i + 1}</span>{highlight(noTpl(l))}{'\n'}</span>
          ))}
        </pre>
      )}
    </div>
  );
}

function LazyDetails({ summary, children }) {
  const [open, setOpen] = useState(false);
  return <details className="cd-sub" onToggle={(e) => setOpen(e.currentTarget.open)}><summary>{summary}</summary>{open ? children : null}</details>;
}

// ---- spend paths ------------------------------------------------------------------------------

function EntryCard({ e, phases, onLine, keyValues, deadlines, words = (t) => t }) {
  const [code, setCode] = useState(false);
  const withDaa = (t) => {
    let s = words(visitorWords(t));
    for (const [name, txt] of Object.entries(deadlines || {})) s = s.split(name).join(`${name} (${txt})`);
    return s;
  };
  const kv = (k) => (keyValues?.[k] ? ` (${short(keyValues[k], 8, 6)})` : '');
  return (
    <article className="cd-entry" data-keyless={e.keyless ? '1' : '0'}>
      <header className="cd-entry-head">
        <span className="cd-mono cd-entry-name">{e.name}({e.params.map((p) => `${p.type} ${p.name}`).join(', ')})</span>
        <Badge tone={(e.gate || (e.keyless ? 'open' : 'sig')) === 'open' ? 'open' : 'key'}>{e.tag ? e.tag.toLowerCase() : e.keyless ? 'keyless, anyone' : 'needs a key'}</Badge>
        {e.ends ? <Badge tone="end">closes the coin</Badge> : null}
        <button type="button" className="cd-link" onClick={() => onLine(e.line)}>line {e.line}</button>
      </header>
      <p className="cd-entry-who">{words(e.who)}</p>
      {!e.keyless && e.signer_keys.some((k) => keyValues?.[k]) ? <p className="cd-dim">{e.signer_keys.filter((k) => keyValues?.[k]).map((k) => `${hn(k)}${kv(k)}`).join(', ')}</p> : null}
      {e.when.length ? <p><strong>When:</strong> {withDaa(e.when.join('; '))}.</p> : <p><strong>When:</strong> no phase or time condition of its own.</p>}
      {e.effect.length ? <p><strong>Result:</strong> {words(visitorWords(e.effect.join('; ')))}.</p> : null}
      {e.oracle_keys?.length ? <p><strong>Signed data:</strong> a message signed by the {e.oracle_keys.map(humanName).join(', ')} is checked on chain.</p> : null}
      <button type="button" className="cd-toggle" onClick={() => setCode((x) => !x)} aria-expanded={code}>{code ? 'Hide' : 'Show'} all {e.requires.length} checks</button>
      {code ? (
        <ol className="cd-checks">
          {e.requires.map((r, i) => (
            <li key={i}><span>{r.text.replace(/^phase is (\d+)$/, (m, p) => (phases?.[p] ? `${m} (${phases[p]})` : m))}</span><code className="cd-mono">require({r.code})</code><button type="button" className="cd-link" onClick={() => onLine(r.line)}>{r.line}</button></li>
          ))}
          {e.values?.length ? <li className="cd-checks-vals"><span>Computed values</span><code className="cd-mono">{e.values.map((v) => `${v.name} = ${v.expr}`).join('\n')}</code></li> : null}
        </ol>
      ) : null}
    </article>
  );
}

// ---- verify a source yourself ---------------------------------------------------------------

function VerifyBox({ row, checkTarget }) {
  const [src, setSrc] = useState('');
  const [ctor, setCtor] = useState('');
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const target = checkTarget || '';
  const run = async () => {
    setBusy(true); setRes(null);
    try {
      let args = null;
      if (ctor.trim()) args = JSON.parse(ctor);
      const r = await fetch(apiUrl('/compile'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: src, constructor_args: args, language: 'silverscript' }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.success) throw new Error(j.error || 'The source did not compile.');
      const p2sh = String(j.p2sh_script_hex || '').toLowerCase();
      setRes({ ok: !!target && p2sh === target.toLowerCase(), p2sh, contract: j.contract_name, bytes: j.bytecode_len, compiler: j.compiler_sha256 });
    } catch (e) { setRes({ error: String(e.message || e) }); }
    setBusy(false);
  };
  return (
    <div className="cd-verify">
      <p className="cd-dim">Paste SilverScript and its constructor arguments (silverc JSON). It is compiled on the pinned silverc and the lock it gives is compared with {row ? 'this coin\'s lock on chain' : 'the lock you name'}. Nothing is signed or sent.</p>
      <textarea className="cd-ta" rows={6} value={src} onChange={(e) => setSrc(e.target.value)} placeholder="pragma silverscript ^0.1.0; ..." aria-label="SilverScript source" spellCheck={false} />
      <textarea className="cd-ta" rows={3} value={ctor} onChange={(e) => setCtor(e.target.value)} placeholder='[{"kind":"int","value":1}, ...]' aria-label="Constructor arguments" spellCheck={false} />
      <div className="cd-row"><button type="button" className="cd-btn" disabled={busy || !src.trim()} onClick={run}>{busy ? 'Compiling...' : 'Compile and compare'}</button><span className="cd-dim cd-mono">target {target ? short(target, 14, 6) : 'none'}</span></div>
      {res?.error ? <p className="cd-bad">{res.error}</p> : null}
      {res && !res.error ? <p className={res.ok ? 'cd-good' : 'cd-bad'}>{res.ok ? `Match: ${res.contract} compiles to exactly this lock.` : `No match: ${res.contract} compiles to ${short(res.p2sh, 14, 6)}.`}</p> : null}
    </div>
  );
}

// ---- the panel ------------------------------------------------------------------------------

/** The compiled code bytes of a published contract: its pinned script, or its code with zero state. */
export function codeOf(c) {
  if (!c) return '';
  if (c.redeem_hex) return c.redeem_hex;
  if (c.pin_redeem_hex) return c.pin_redeem_hex;
  if (c.prefix_hex != null && c.suffix_hex) return `${c.prefix_hex}${'00'.repeat(Number(c.state_len || 0))}${c.suffix_hex}`;
  return '';
}

function stateRows(row, spec, phases, daaNow) {
  const st = row?.state || {};
  const names = Object.keys(st);
  return names.map((k) => {
    const v = st[k];
    let shown = typeof v === 'object' ? JSON.stringify(v) : String(v);
    let extra = '';
    if (k === 'phase' && phases?.[v]) extra = phases[v];
    if (/amount|stake|pool|price|ticket/i.test(k) && Number.isFinite(Number(v))) {
      const b = (spec?.bounds || []).find((x) => x.field === k && x.unit);
      if (b) extra = kasOfSompi(Number(v) * b.unit.sompi_per);
    }
    // A deadline reads once, as its DAA score plus the UTC estimate, not the raw number beside it.
    if (isDeadlineName(k) && Number(v) > 1e6) return [hn(k), <span key={k}>{daaUtc(v, daaNow)}</span>, ''];
    if (isHex64(v) && /^0+$/.test(v)) extra = 'empty';
    return [hn(k), <span className="cd-mono cd-break" key={k}>{isHex64(shown) ? short(shown, 12, 8) : shown}{isHex64(shown) && !/^0+$/.test(shown) ? <Copy text={shown} /> : null}</span>, extra];
  });
}

function feeOwnerOf(row, kindSpec) {
  const st = row?.state || {};
  const cv = row?.ctor_values || {};
  const cands = [st.owner_pk, st.fee_owner, st.fee_owner_pk, st.creator_pk, cv.init_owner, cv.owner_pk, cv.init_owner_pk, row?.fee_owner_pk, row?.owner_pk, row?.fee_vault_owner_pk];
  const v = cands.map((x) => keyHex(x)).find((x) => isHex64(x) || /^[0-9a-f]{66}$/i.test(x));
  return v || kindSpec?.fee?.owner_pk_hex || kindSpec?.fee?.vault_owner_pk_hex || '';
}

function kindsOf(kind, game) {
  const k = [kind, ...((game?.tables || []).map((t) => t?.kind))].filter(Boolean);
  return [...new Set(k)];
}

export default function CovenantDetails({ kind: siteKind, row, title, game }) {
  const kinds = row ? [siteKind] : kindsOf(siteKind, game);
  const [selKind, setSelKind] = useState('');
  const kind = row ? siteKind : (selKind || (kinds.length > 1 ? kinds[kinds.length - 1] : siteKind));
  const { spec: kindSpec, error } = useCovenantSpec(kind);
  const [pick, setPick] = useState(0);
  const [focus, setFocus] = useState({ c: null, line: 0 });
  const redeem = row?.redeem_hex || row?.current_coin?.redeem_hex || '';
  const versions = kindSpec?.versions || [];
  const matched = useMemo(() => (row ? matchContract(versions, redeem) : null), [row, versions, redeem]);
  const legacyHit = useLegacyMatch(row, versions, matched, kindSpec?.silverc_sha256);
  const byHash = row?.template_hash ? versions.findIndex((v) => v.template_hash === row.template_hash) : -1;
  const vIdx = matched ? versions.indexOf(matched.version) : legacyHit.version ? versions.indexOf(legacyHit.version) : byHash >= 0 ? byHash : row?.legacy ? Math.max(0, versions.findIndex((v) => v.legacy)) : pick;
  const ver = versions[vIdx] || null;
  const contract = matched?.contract || ver;
  const spec = contract?.spec || null;
  const coin = useCoinCheck(row);
  const history = useHistory(row);
  const daaNow = useDaaNow();
  const eventListing = useEventListing(row, siteKind);
  const deadlines = useMemo(() => {
    const out = {};
    for (const [k, v] of Object.entries({ ...(row?.ctor_values || {}), ...(row?.state || {}) })) if (isDeadlineName(k) && Number(v) > 1e6) out[hn(k)] = daaUtc(v, daaNow);
    return out;
  }, [row, daaNow]);
  const linked = [...(ver?.linked || []), ...(kindSpec?.linked || [])];
  const phases = { ...(spec?.phases || {}) };
  const owner = row ? feeOwnerOf(row, kindSpec) : (kindSpec?.fee?.owner_pk_hex || '');
  const keyValues = useMemo(() => {
    const out = {};
    const st = row?.state || {};
    const cv = row?.ctor_values || {};
    for (const [k, v] of Object.entries({ ...cv, ...st })) if (isHex64(v) && !/^0+$/.test(v)) out[k] = v;
    return out;
  }, [row]);
  const onLine = (c) => (line) => { setFocus({ c: c.source_sha256, line }); document.getElementById('cd-source')?.setAttribute('open', ''); };
  const valueSompi = Number(row?.current_coin?.value_sompi ?? coin.amount ?? 0);
  const tvl = Number(row?.tvl_sompi ?? valueSompi);
  const feeAccrued = row?.fee_accrued_sompi ?? row?.accrued_fee_sompi ?? null;
  const feeBps = row?.fee_bps ?? kindSpec?.fee?.default_bps;

  if (error) return <div className="cd-wrap"><p className="cd-dim">{error}</p></div>;
  if (!kindSpec) return <div className="cd-wrap"><p className="cd-dim">Reading the covenant spec...</p></div>;

  const legacyVerified = !!legacyHit.version;
  const instanceVerified = !!(row && (matched || legacyVerified) && coin.match && (contract?.verified || legacyVerified));
  const templateVerified = !!ver?.verified && linked.every((l) => l.verified);
  // no written explanation, only the code, the chain facts and what the creator wrote.
  const creatorText = String(eventListing?.description || eventListing?.summary || '').trim();
  const codeHex = redeem || ver?.pin_redeem_hex || (contract?.suffix_hex != null && contract?.prefix_hex != null ? `${contract.prefix_hex}${'00'.repeat(Number(contract.state_len || 0))}${contract.suffix_hex}` : '');
  const codeNote = redeem ? '' : ver?.pin_redeem_hex ? 'Built with the values the registry pins. Each event compiles its own values into the code.' : Number(contract?.state_len || 0) ? `The ${contract.state_len} state bytes are shown as zeros. Each coin carries its own state there.` : '';
  const sourceTarget = coin.onchain || (redeem ? p2shOf(redeem) : '');

  return (
    <div className="cd-wrap" data-covenant-details={kind}>
      <div className="cd-term">
        <div className="cd-bar" aria-hidden="true"><span /><span /><span /><em>{row ? `covex details ${kind}/${short(row.covenant_id || row.genesis_tx_id, 8, 6)}` : `covex details ${kind}`}</em></div>
        <div className="cd-head">
          <h3 className="cd-title">{title || kindSpec.title} <span className="cd-dim cd-mono">{contract?.contract || kindSpec.contract}</span></h3>
          <div className="cd-badges">
            {row ? <Badge ok={instanceVerified}>{instanceVerified ? 'Verified source' : coin.loading || legacyHit.loading ? 'Checking the chain' : 'Source not matched yet'}</Badge> : <Badge ok={templateVerified}>{templateVerified ? 'Verified source' : 'Source not verified'}</Badge>}
            {ver?.legacy ? <Badge tone="legacy">Legacy version</Badge> : null}
            {ver?.create_closed ? <Badge tone="legacy">Closed to new instances</Badge> : null}
            {eventListing && !eventListing.house ? <Badge ok={!!eventListing.source_verified}>{eventListing.source_verified ? 'Event source verified' : 'Event source not verified'}</Badge> : null}
            <Badge tone="key">Enforced on Kaspa</Badge>
          </div>
          {!row && kinds.length > 1 ? (
            <div className="cd-vers" role="group" aria-label="Contract">
              {kinds.map((k) => <button type="button" key={k} className={`cd-ver${k === kind ? ' cd-ver-on' : ''}`} onClick={() => { setSelKind(k); setPick(0); }}>{(game?.tables || []).find((t) => t.kind === k)?.title || k}</button>)}
            </div>
          ) : null}
          {!row && versions.length > 1 ? (
            <div className="cd-vers" role="group" aria-label="Contract version">
              {versions.map((v, i) => <button type="button" key={`${v.template_hash || i}`} className={`cd-ver${i === vIdx ? ' cd-ver-on' : ''}`} onClick={() => setPick(i)}>{v.table?.name || (v.legacy ? 'Legacy' : 'Current')} <span className="cd-mono">{String(v.template_hash || v.pin_template_hash || '').slice(0, 8)}</span></button>)}
            </div>
          ) : null}
        </div>
        <div className="cd-summary">
          {creatorText ? <><p className="cd-label">From the creator</p><p className="cd-creator">{creatorText}</p></> : null}
          {row ? <p className="cd-instance-line">This one holds <strong>{kasOfSompi(valueSompi)}</strong>{feeBps != null ? <> with a fixed fee of <strong>{Number(feeBps) / 100}%</strong></> : null}.{owner ? <> Fee owner key <ChainId value={owner} kind="pubkey" />.</> : null}</p> : null}
        </div>
      </div>

      <PublishedSource key={kind+':'+vIdx+':'+(row?.covenant_id||'')} legacy={{
        contract,redeem,compiler:kindSpec.silverc_sha256,verified:instanceVerified,
        steps:history.hops.slice().reverse().map((h,i)=>({txid:h.tx_id,label:i?'Transition':'Earliest recorded',contract:contract?.contract}))
      }}/>
      <EventListingSection listing={eventListing} keyValues={keyValues} />

      {row ? (
        <Section id="chain" title="Chain state">
          <KV rows={[
            ['covenant id', <span className="cd-mono cd-break" key="c">{row.covenant_id || 'not bound'}{row.covenant_id ? <Copy text={row.covenant_id} /> : null}</span>],
            ['current coin', <span key="t" className="cd-id-line"> <ChainId value={row.current_coin?.tx_id} kind="txid" />:{row.current_coin?.index ?? 0}</span>, row.current_coin?.unspent === false ? 'spent' : 'unspent on the node'],
            row.current_coin?.address ? ['address', <ChainId key="a" value={row.current_coin.address} kind="address" />] : null,
            ['amount in the coin', kasOfSompi(valueSompi)],
            ['value locked (TVL)', kasOfSompi(tvl), row?.tvl_sompi != null ? 'read from the chain' : 'the unspent coin of this covenant'],
            feeAccrued != null ? ['fee kept in the covenant', kasOfSompi(feeAccrued)] : null,
            feeBps != null ? ['fixed fee', `${Number(feeBps) / 100}% (${feeBps} basis points)`] : null,
            owner ? ['fee owner public key', <ChainId key="o" value={owner} kind="pubkey" />, 'only this key can take the fee out'] : null,
            ['genesis', <ChainId key="g" value={row.genesis_tx_id} kind="txid" />],
            ['code id', (row.template_hash || ver?.template_hash || ver?.pin_template_hash) ? <ChainId key="th" value={row.template_hash || ver?.template_hash || ver?.pin_template_hash} kind="script" /> : <span key="th">one compile per instance</span>, matched ? `matched: ${matched.contract.role === 'main' ? matched.contract.contract : matched.contract.role}` : legacyVerified ? 'matched: compiled from this source' : ''],
          ]} />
          <div className="cd-proof">
            <p className="cd-label">Proof chain</p>
            <ol>
              <li className={contract?.verified || legacyVerified ? 'cd-good' : 'cd-bad'}>{!contract?.verified && legacyVerified ? `The published source file (sha256 ${String(contract?.source_sha256 || '').slice(0, 8)}) is the one this event compiles from, on silverc ${String(kindSpec.silverc_sha256 || '').slice(0, 8)}.` : `Source recompiled on silverc ${String(kindSpec.silverc_sha256 || '').slice(0, 8)} gives the registry code id ${contract?.verified ? 'exactly' : 'NOT'}.`}</li>
              <li className={matched || legacyVerified ? 'cd-good' : ver?.per_instance ? 'cd-dim' : 'cd-bad'}>{matched ? `This coin's script is that compiled code with ${matched.contract.state_len} bytes of state.` : legacyVerified ? 'This source, compiled with this event\'s own values on the pinned silverc, gives exactly the lock that Kaspa holds from its first transaction.' : legacyHit.loading ? 'Compiling the source with this event\'s values...' : ver?.per_instance ? 'This kind compiles its values into the code, so its script is checked by the compile box below.' : 'This coin\'s script did not match a verified build.'}</li>
              <li className={coin.match ? 'cd-good' : coin.loading ? 'cd-dim' : 'cd-bad'}>{coin.loading ? 'Reading the lock on chain...' : coin.match ? `On chain the coin is locked to blake2b(script) = ${short(coin.computed.slice(4, -2), 10, 6)}.` : coin.error || 'The lock on chain does not equal blake2b of this script.'}</li>
            </ol>
          </div>
          {Object.keys(row.state || {}).length ? <><p className="cd-label">State fields on chain</p><KV rows={stateRows(row, spec, phases, daaNow)} /></> : null}
          {row.ctor_values && Object.keys(row.ctor_values).length ? <><p className="cd-label">Constructor values</p><KV rows={Object.entries(row.ctor_values).map(([k, v]) => (isDeadlineName(k) && Number(v) > 1e6 ? [hn(k), <span key={k}>{daaUtc(v, daaNow)}</span>, ''] : [hn(k), <span className="cd-mono cd-break" key={k}>{isHex64(v) ? short(v, 12, 8) : String(typeof v === 'object' ? JSON.stringify(v) : v)}</span>, '']))} /></> : null}
        </Section>
      ) : null}

      {codeHex ? (
        <Section id="compiled" title="Compiled code">
          <CompiledCode hex={codeHex} name={contract?.contract || kindSpec.contract || kind} compiler={kindSpec.silverc_sha256 || SILVERC_PIN} hash={row?.template_hash || ver?.template_hash || ver?.pin_template_hash || ''} note={codeNote} entryNames={Object.keys(contract?.abi || {})} />
        </Section>
      ) : null}

      {spec && (spec.bounds.length || spec.constants.length || ver?.table) ? (
        <Section id="rules" title="Limits and constants" open={false}>
          {spec.bounds.length ? (
            <table className="cd-table">
              <thead><tr><th>Value</th><th>Lowest</th><th>Highest</th><th>Checked in</th></tr></thead>
              <tbody>{spec.bounds.map((b) => <tr key={b.field}><td>{hn(b.field)}</td><td className="cd-mono">{b.min}{b.kas?.min ? ` = ${b.kas.min}` : /fee_bps/.test(b.field) ? ` = ${Number(b.min) / 100}%` : ''}</td><td className="cd-mono">{b.max}{b.max_exclusive ? ' (below)' : ''}{b.kas?.max ? ` = ${b.kas.max}` : /fee_bps/.test(b.field) ? ` = ${Number(b.max) / 100}%` : ''}</td><td className="cd-mono">{b.in}</td></tr>)}</tbody>
            </table>
          ) : null}
          {spec.constants.length ? (
            <table className="cd-table">
              <thead><tr><th>Constant</th><th>Value</th><th>Equals</th></tr></thead>
              <tbody>{spec.constants.map((c) => <tr key={c.name}><td className="cd-mono">{c.name}</td><td className="cd-mono">{c.value}</td><td>{/KAS|%|DAA/.test(String(c.meaning || '')) ? c.meaning : ''}</td></tr>)}</tbody>
            </table>
          ) : null}
          {ver?.table?.clock_initial ? <KV rows={[['clock', `${ver.table.clock_initial} DAA per player, ${durationOfDaa(ver.table.clock_initial)}`]]} /> : null}
        </Section>
      ) : null}

      {spec?.features?.oracle?.keys?.some((k) => keyValues[k] || row?.ctor_values?.[k]) ? (
        <Section id="fair" title="Signed price keys">
          {spec.features.oracle.keys.map((k) => keyValues[k] || row?.ctor_values?.[k] ? <p key={k} className="cd-mono cd-break">{hn(k)}: {keyValues[k] || row?.ctor_values?.[k]}</p> : null)}
        </Section>
      ) : null}

      {spec ? (
        <Section id="layout" title="Constructor and state layout" open={false}>
          <table className="cd-table"><thead><tr><th>Constructor</th><th>Type</th></tr></thead><tbody>{spec.params.map((p) => <tr key={p.name}><td className="cd-mono">{p.name}</td><td className="cd-mono">{p.type}</td></tr>)}</tbody></table>
          <table className="cd-table"><thead><tr><th>State field</th><th>Type</th></tr></thead><tbody>{spec.fields.map((f) => <tr key={f.name}><td className="cd-mono">{f.name}</td><td className="cd-mono">{f.type}</td></tr>)}</tbody></table>
          {contract?.abi ? <p className="cd-dim cd-mono cd-break">Entry selectors: {Object.entries(contract.abi).map(([k, v]) => `${k} ${v.dispatch_tag}`).join(', ')}</p> : null}
        </Section>
      ) : null}

      {linked.length ? (
        <Section id="linked" title="Linked covenants" count={linked.length} open={false}>
          {linked.map((l, i) => (
            <LazyDetails key={`${l.role}-${i}`} summary={<>{l.role}: <span className="cd-mono">{l.contract || l.spec?.contract}</span> <Badge ok={l.verified}>{l.verified ? 'verified' : 'unverified'}</Badge></>}>
              {codeOf(l) ? <CompiledCode hex={codeOf(l)} name={l.contract || l.role} compiler={kindSpec.silverc_sha256 || SILVERC_PIN} hash={l.template_hash || l.compiled_template_hash || ''} /> : null}
              <SourceBlock c={l} focusLine={focus.c === l.source_sha256 ? focus.line : 0} />
            </LazyDetails>
          ))}
        </Section>
      ) : null}

      {contract ? (
        <Section id="source" title="SilverScript source">
          <ul className="cd-checklist">{(contract.checks || []).map((c, i) => <li key={i} className={c.ok ? 'cd-good' : 'cd-bad'}>{visitorWords(c.check)}{c.got ? <span className="cd-dim cd-mono"> {short(c.got, 12, 6)}</span> : null}</li>)}</ul>
          <SourceBlock c={contract} focusLine={focus.c === contract.source_sha256 ? focus.line : 0} />
        </Section>
      ) : null}

      {row ? (
        <Section id="history" title="Transaction history" count={history.hops.length}>
          {history.hops.length ? (
            <ol className="cd-hist">
              {history.hops.map((h, n) => (
                <li key={h.tx_id}>
                  <span className="cd-mono cd-dim">{history.hops.length - n}</span>
                  <ChainId value={h.tx_id} kind="txid" />
                  <span>{h.tx_id === row.genesis_tx_id ? 'created' : n === 0 ? 'current coin' : 'step'}, {kasOfSompi(h.value)} kept, {h.inputs} in, {h.outputs} out{h.payouts.length ? `, paid out ${h.payouts.map((p) => kasOfSompi(p.amount)).join(', ')}` : ''}</span>
                  <span className="cd-dim">{h.time ? new Date(h.time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : ''}</span>
                </li>
              ))}
            </ol>
          ) : null}
          {history.loading ? <p className="cd-dim">Reading the chain...</p> : null}
          {history.error ? <p className="cd-dim">{history.error}</p> : null}
        </Section>
      ) : game ? (
        <Section id="listing" title="Instances on chain">
          <p>{(game.waiting || []).length} waiting, {(game.active || []).length} live, {(game.finished || []).length} finished. Only coins the node shows unspent with a covenant id are listed.</p>
        </Section>
      ) : null}

      <Section id="verify" title="Verify a source yourself" open={false}>
        <VerifyBox row={row} checkTarget={sourceTarget} />
      </Section>
      <p className="cd-foot cd-dim">Read from the published SilverScript source and from Kaspa.</p>
    </div>
  );
}
