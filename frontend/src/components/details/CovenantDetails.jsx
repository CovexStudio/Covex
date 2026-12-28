// CovenantDetails.jsx (, 2026-11-26). The Details panel of every covenant
// site and instance. It renders only from /covenant-spec/<kind>.json (written at build time by
// scripts/gen-covenant-spec.mjs from the SilverScript source, recompiled on the pinned silverc and
// matched to the registry) and from the chain (the listing row, the public Kaspa API). No line of
// it is typed by hand: the only free text is the author's comments inside the source.
import { ExplorerLink } from '../ExplorerLink.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  checkedListingSource, checkSource, listingFor, publishedSourceFile,
} from '../../lib/covenantSpec/publishedFile.js';
import { asSompi, checkedCompilation, matchContract, p2shOf } from '../../lib/covenantSpec/instanceProof.js';
import { registryBuildIssue, versionsForRow } from '../../lib/legacySourceMatch.js';
import { useInstanceEvidence } from './useInstanceEvidence.js';
export { p2shOf };
import { apiUrl } from '../../lib/apiBase';
import { dropUnbackedOwnerClaim, durationOfDaa, humanName, kasOfSompi, noDash, summarize, visitorWords } from '../../lib/covenantSpec/extract.js';
import { formatDaaDeadline, formatDaaTarget, observeDaa, tickDaa } from '../../lib/daa.js';
import { ChainId } from '../ChainId.jsx';
import { chessGameFee } from '../../lib/chessGameFee.js';
import { keyHex } from '../../lib/keyHex.js';
import CompiledCode, { SILVERC_PIN } from './CompiledCode.jsx';
import { stripComments } from '../../lib/platform/stripComments.js';
import './covenantDetails.css';
import PublishedSource from './PublishedSource.jsx';

const KASPA_API = 'https://api.kaspa.org';

// Translate human-facing descriptions only. Source text and identifiers
// in the inspector must stay byte-for-byte identical to the published file.
const noTpl = (v) => (typeof v === 'string' ? v.replace(/TEMPLATE/g, 'CODE').replace(/Template/g, 'Code').replace(/template/g, 'code') : v);
const noTplDeep = (v) => (Array.isArray(v) ? v.map(noTplDeep) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, /url|sha|hash|hex|file/i.test(k) ? x : noTplDeep(x)])) : noTpl(v));
const hn = (k) => noTpl(humanName(k));

const specCache = new Map();
export function useCovenantSpec(kind) {
  const [state, setState] = useState({ kind, spec: specCache.get(kind) || null, error: '' });
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!kind) return undefined;
    if (specCache.has(kind)) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    let active = true;
    fetch('/covenant-spec/' + encodeURIComponent(kind) + '.json', {
      cache: 'no-cache', signal: controller.signal, credentials: 'omit', redirect: 'error',
    }).then(async (r) => {
      if (!r.ok) throw new Error('missing');
      const data = await r.json();
      if (data?.kind !== kind || data.schema !== 'covex-covenant-spec-kind/1'
        || !Array.isArray(data.versions) || !data.versions.length) throw new Error('incomplete');
      const spec = noTplDeep(data);
      if (!active) return;
      if (specCache.size >= 24) specCache.delete(specCache.keys().next().value);
      specCache.set(kind, spec);
      setState({ kind, spec, error: '' });
    }).catch(() => {
      if (active) setState({ kind, spec: null, error: 'Published source details are unavailable for this version.' });
    }).finally(() => clearTimeout(timer));
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [kind, attempt]);
  const current = specCache.has(kind) ? { spec: specCache.get(kind), error: '' } : state.kind === kind ? state : { spec: null, error: '' };
  return { ...current, reload: () => { setState({ kind, spec: null, error: '' }); retry((n) => n + 1); } };
}

const short = (s, a = 10, b = 8) => { const t = String(s || ''); return t.length > a + b + 3 ? `${t.slice(0, a)}...${t.slice(-b)}` : t; };
const isHex64 = (v) => /^[0-9a-f]{64}$/i.test(String(v || ''));

// ---- small pieces ---------------------------------------------------------------------------

// ----: network clock, event listing source ----------------------------------------------

let daaNowCache = null;
/** The current virtual DAA score from the public Kaspa API, to turn deadlines into a UTC estimate. */
function useDaaNow() {
  const [d, setD] = useState(daaNowCache);
  useEffect(() => {
    if (daaNowCache && Date.now() - daaNowCache.at < 60000) return undefined;
    let dead = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    fetch(KASPA_API + '/info/blockdag', { signal: controller.signal, credentials: 'omit' }).then((r) => (r.ok ? r.json() : null)).then((j) => {
      const v = Number(j?.virtualDaaScore);
      if (!dead && Number.isFinite(v) && v > 0) { daaNowCache = { daa: v, at: Date.now() }; observeDaa(v, daaNowCache.at); setD(daaNowCache); }
    }).catch(() => {}).finally(() => clearTimeout(timer));
    return () => { dead = true; controller.abort(); clearTimeout(timer); };
  }, []);
  return d;
}
/** "DAA score 123, about 26 Nov 2026, 14:05 UTC" with the same measured rate as every countdown (lib/daa.js). */
export function daaUtc(v, now) {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(now?.daa) || now.daa <= 0 ||
      !Number.isSafeInteger(now.at) || now.at > Date.now() || Date.now() - now.at >= 60000) {
    return formatDaaTarget(v) || 'DAA unavailable';
  }
  const cur = tickDaa(now.daa, now.at, Date.now()) || now.daa;
  const r = formatDaaDeadline(v, cur, Date.now());
  return r.utc ? `${r.daa}, ${n <= now.daa ? `passed, ${r.utc}` : r.utc}` : r.daa;
}
const isDeadlineName = (k) => /deadline|expir|_daa$|until|end_at|ends_at|close_at|timeout_at|lock_until/i.test(String(k));

let listingsCache = null;
function fetchListings() {
  if (!listingsCache || listingsCache.until < Date.now()) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const promise = fetch(apiUrl('/events/listings'), { signal: controller.signal })
      .then((r) => { if (!r.ok) throw new Error('Unavailable'); return r.json(); })
      .then((j) => {
        if (!Array.isArray(j?.listings)) throw new Error('Incomplete response');
        return j.listings;
      })
      .catch(() => { if (listingsCache?.promise === promise) listingsCache = null; return []; })
      .finally(() => clearTimeout(timer));
    listingsCache = { promise, until: Date.now() + 15000 };
  }
  return listingsCache.promise;
}
function useEventListing(row, siteKind) {
  const [list, setList] = useState([]);
  const q = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('event') : null;
  const linked = [row?.listing_id_hex, row?.event_listing_id, row?.event_vault_hash_hex,
    row?.fee_vault_hash_hex, row?.vault_hash_hex, ...Object.values(row?.ctor_values || {}),
    ...Object.values(row?.state || {})].some((v) => /^[0-9a-f]{64}$/i.test(String(v)));
  useEffect(() => {
    if (!q && !linked) return undefined;
    let active = true;
    fetchListings().then((items) => { if (active) setList(items); });
    return () => { active = false; };
  }, [q, linked, row?.genesis_tx_id, siteKind]);
  return listingFor(row, siteKind, q, list);
}

function useListingSource(listing) {
  const [state, set] = useState(null);
  useEffect(() => {
    if (!listing || listing.house) return undefined;
    let active = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const path = '/events/listing/' + listing.listing_id_hex + '/source';
    fetch(apiUrl(path), { signal: controller.signal, redirect: 'error' })
      .then((r) => { if (!r.ok) throw new Error('Unavailable'); return r.json(); })
      .then((j) => checkedListingSource(listing, j))
      .then((value) => { if (active) set({ listing, value }); })
      .catch(() => {
        if (active) set({ listing, value: { verified: false, note: 'The event source could not be matched to this listing.' } });
      }).finally(() => clearTimeout(timer));
    return () => { active = false; controller.abort(); clearTimeout(timer); };
  }, [listing]);
  return state?.listing === listing ? state?.value : null;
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
  const { spec: v9house } = useCovenantSpec(listing?.house && listing?.kind ? `_listing_${listing.kind}` : '');

  const [focus, setFocus] = useState(0);
  if (!listing) return null;
  const third = !listing.house;
  // A v9 listing is identified by both IDs. A different listing from the
  // same kind cannot establish this event's fee rule. The v8 reference
  // remains available for explicitly historical listings.
  const legacyHouse = listing.legacy === true;
  const house = legacyHouse ? v8house : v9house || v8house;
  const bound = !legacyHouse && (listing.legacy === false || listing.legacy === undefined) &&
    isHex64(listing.listing_id_hex) && isHex64(listing.listing_cid_hex) &&
    v9house?.listing_id_hex === listing.listing_id_hex && v9house.listing_cid_hex === listing.listing_cid_hex;
  const text = third && src?.verified ? src.source : '';
  const c = third
    ? (src?.verified ? { file: 'event_listing.sil', inline: text, source_sha256: src.source_sha256, source_url: `data:text/plain;charset=utf-8,${encodeURIComponent(text)}`, bytes: new TextEncoder().encode(text).length } : null)
    : house?.versions?.[0] || null;
  const houseChecked = listing.house === true && (legacyHouse || bound) &&
    house?.silverc_sha256 === SILVERC_PIN && !registryBuildIssue(c);
  const enforced = houseChecked && bound && v9house.enforced === true;
  return (
    <Section id="event" title={third ? 'This event: creator source' : 'This event'}>
      <div className="cd-badges">
        {third ? <Badge ok={!!src?.verified}>{src == null ? 'Checking the source' : src.verified ? 'Verified source' : 'Source not verified'}</Badge> : <Badge ok={houseChecked}>{houseChecked ? 'Verified source' : 'Source not verified'}</Badge>}
        <Badge tone="key">{third ? 'Published by its creator' : 'House event'}</Badge>
        {listing.status ? <Badge tone={listing.status === 'open' ? 'open' : 'legacy'}>{listing.status === 'open' ? 'Open on chain' : `Listing ${listing.status}`}</Badge> : null}
      </div>
      <KV rows={[
        listing.title ? ['event', listing.title] : null,
        ['listing id', <span key="l" className="cd-mono cd-break">{listing.listing_id_hex}<Copy text={listing.listing_id_hex} /></span>],
        ['event fee', `${Number(listing.fee_bps) / 100}% (${listing.fee_bps} basis points), set once at publish`],
        ['creator key', <span key="o" className="cd-mono cd-break">{listing.owner_pk_hex}<Copy text={listing.owner_pk_hex} /></span>, 'only this key can close the event or withdraw its fees'],
        enforced ? ['fee enforced by', neutralWords(listing.kind, 'Kaspa: this listing coin checks every game start and refuses a game that pays another fee vault or another fee')] : null,
        listing.listing_cid_hex ? ['listing covenant id', <span key="c" className="cd-mono cd-break">{listing.listing_cid_hex}<Copy text={listing.listing_cid_hex} /></span>] : null,
        listing.listing_address ? ['listing coin', <ExplorerLink key="a" className="cd-mono cd-link cd-break" kind="address" value={listing.listing_address} network={listing.network ?? 'mainnet'}>{listing.listing_address}</ExplorerLink>] : null,
        listing.vault_address ? ['event fee vault', <ExplorerLink key="v" className="cd-mono cd-link cd-break" kind="address" value={listing.vault_address} network={listing.network ?? 'mainnet'}>{listing.vault_address}</ExplorerLink>] : null,
        third && src?.verified ? ['source sha256', <span key="s" className="cd-mono cd-break">{src.source_sha256}<Copy text={src.source_sha256} /></span>] : null,
        third && src?.verified ? ['compiled on', <span key="p" className="cd-mono">silverc {String(src.compiler_sha256).slice(0, 8)}</span>, 'the pinned compiler'] : null,
        third && src?.verified ? ['lock on chain', <span key="k" className="cd-mono cd-break">{src.script_public_key_hex}</span>, 'aa20 + blake2b(compiled script) + 87'] : null,
      ]} />
      {third ? (
        <div className="cd-proof">
          <p className="cd-label">Proof</p>
          {src?.verified ? <p className="cd-good">{noDash(`The creator's SilverScript source, ${src.proof}. The event was listed only after this check passed.`)}</p> : <p className="cd-bad">{src?.note || 'Reading the event source'}</p>}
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
  const [file, setFile] = useState(null);
  const [attempt, retry] = useState(0);
  const { source_sha256: hash, source_url: path, inline } = c;
  const current = file?.hash === hash && file?.path === path && file?.inline === inline && file?.attempt === attempt;
  const text = current ? file.text : '';
  const err = current ? file.error : '';
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const read = async () => inline != null
      ? checkSource(inline, hash)
      : publishedSourceFile(path, hash, controller.signal);
    read().then((value) => {
      if (active) setFile({ hash, path, inline, attempt, text: value });
    }).catch(() => {
      if (active) setFile({ hash, path, inline, attempt, error: controller.signal.aborted
        ? 'Source lookup timed out.' : 'The published file could not be verified against its SHA-256.' });
    }).finally(() => clearTimeout(timer));
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [hash, path, inline, attempt]);
  useEffect(() => {
    if (!focusLine || !text) return;
    document.getElementById(`cd-l-${c.source_sha256.slice(0, 8)}-${focusLine}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [focusLine, text, c.source_sha256]);
  // Never display source comments on Details (hash verification still runs on the exact published bytes above).
  const shown = text ? stripComments(text) : '';
  const [dl, setDl] = useState('');
  useEffect(() => {
    if (!shown) { setDl(null); return undefined; }
    const url = URL.createObjectURL(new Blob([shown], { type: 'text/plain;charset=utf-8' }));
    setDl({ url, shown });
    return () => URL.revokeObjectURL(url);
  }, [shown]);
  const lines = shown ? shown.replace(/\n$/, '').split('\n') : [];
  return (
    <div className="cd-src">
      <div className="cd-src-head">
        <span className="cd-mono">{c.file}</span>
        <span className="cd-dim cd-mono cd-break">{c.bytes?.toLocaleString('en-US')} bytes, sha256 {c.source_sha256}</span>
        {text && <Badge ok>{shown === text ? 'File hash matches' : 'Source hash matches. Comments omitted in this copy.'}</Badge>}
        {shown && dl?.shown === shown ? <a className="cd-link" href={dl.url} download={c.file}>download .sil</a> : null}
        {shown && <Copy text={shown} />}
      </div>
      {err ? <p role="alert" className="cd-dim">{err} <button type="button" className="cd-btn" onClick={() => retry((n) => n + 1)}>Retry</button></p> : !text ? <p role="status">Checking published bytes</p> : (
        <pre className="cd-code" tabIndex={0} aria-label={`${c.file} source`}>
          {lines.map((l, i) => (
            <span key={i} id={`cd-l-${c.source_sha256.slice(0, 8)}-${i + 1}`} className={`cd-line${focusLine === i + 1 ? ' cd-line-on' : ''}`}><span className="cd-ln">{i + 1}</span>{highlight(l)}{'\n'}</span>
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
  const request = useRef(null);
  useEffect(() => () => { request.current?.abort(); request.current = null; }, []);
  const cancel = () => {
    request.current?.abort();
    request.current = null;
    setBusy(false);
    setRes(null);
  };
  const run = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const timer = setTimeout(() => controller.abort(), 20000);
    setBusy(true);
    setRes(null);
    try {
      const args = ctor.trim() ? JSON.parse(ctor) : null;
      if (args !== null && !Array.isArray(args)) throw new Error('Use an array of constructor arguments in declaration order.');
      const r = await fetch(apiUrl('/compile'), {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ source: src, constructor_args: args, language: 'silverscript' }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.success) throw new Error(j.error || 'The source did not compile.');
      const verified = checkedCompilation(j, SILVERC_PIN);
      if (!verified) throw new Error('Compiler identity or script commitment could not be verified.');
      if (request.current === controller) setRes({ p2sh: verified.lock });
    } catch (e) {
      if (request.current === controller) setRes({ error: controller.signal.aborted
        ? 'Compilation timed out. Your code is still here. Try again.'
        : e instanceof SyntaxError ? 'Check the constructor JSON for missing quotes or commas.' : String(e.message || e) });
    } finally {
      clearTimeout(timer);
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  };
  return (
    <div className="cd-verify">
      <p className="cd-dim">Use public SilverScript and constructor arguments only. Covex sends them to the pinned compiler. {checkTarget ? 'Compare the result with this indexed output.' : row ? 'The indexed output is unavailable. You can still inspect the compiled lock.' : 'Inspect the compiled lock below.'}</p>
      <textarea className="cd-ta" rows={6} value={src} onChange={(e) => { cancel(); setSrc(e.target.value); }} placeholder="Paste SilverScript source" aria-label="SilverScript source" spellCheck={false} />
      <textarea className="cd-ta" rows={3} value={ctor} onChange={(e) => { cancel(); setCtor(e.target.value); }} placeholder='[{"kind":"int","value":1}]' aria-label="Constructor arguments" spellCheck={false} />
      <div className="cd-row">
        <button type="button" className="cd-btn" disabled={busy || !src.trim()} onClick={run}>{busy ? 'Compiling' : checkTarget ? 'Compile and compare' : 'Compile script'}</button>
        {busy && <button type="button" className="cd-btn" onClick={cancel}>Cancel</button>}
      </div>
      <div role="status">
        {res?.error ? <p className="cd-bad">{res.error}</p> : null}
        {res && !res.error ? <p className={!checkTarget ? 'cd-dim' : res.p2sh === checkTarget.toLowerCase() ? 'cd-good' : 'cd-bad'}>
          {!checkTarget ? 'Compiled lock' : res.p2sh === checkTarget.toLowerCase() ? 'This script matches the indexed lock.' : 'The compiled lock differs from the indexed output.'}
          {' '}<code className="cd-break">{res.p2sh}</code>
        </p> : null}
      </div>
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
    return [hn(k), <span className="cd-mono cd-break" key={k}>{shown}{isHex64(shown) && !/^0+$/.test(shown) ? <Copy text={shown} /> : null}</span>, extra];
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

export function RegistryBuildNotice({ version, compilerMatches = true }) {
  const issue = registryBuildIssue(version);
  if (!version || (!issue && compilerMatches)) return null;
  const pinned = version.pin_template_hash || version.template_hash;
  const rebuilt = version.compiled_template_hash;
  const mismatch = issue === 'mismatch';
  return (
    <div role="status" className="cd-proof">
      <p className="cd-bad"><strong>{mismatch ? 'Archived build mismatch' : 'Build verification unavailable'}</strong></p>
      <p>{mismatch
        ? 'Rebuilding the published source produced a different code hash from the registry record.'
        : 'The published build could not be verified against its registry record.'} Treat this source as a reference only. Check the exact funding output and script independently before relying on them.</p>
      {mismatch ? <KV rows={[
        ['Registry hash', <span key="registry" className="cd-mono cd-break">{pinned}</span>],
        ['Rebuilt hash', <span key="rebuilt" className="cd-mono cd-break">{rebuilt}</span>],
      ]} /> : null}
    </div>
  );
}

const UNAVAILABLE_SPEC = Object.freeze({ versions: [], linked: [] });

export default function CovenantDetails({ kind: siteKind, row, title, game, chessTable, indexUnavailable = false }) {
  const kinds = row ? [siteKind] : kindsOf(siteKind, game);
  const [selKind, setSelKind] = useState('');
  const kind = row ? siteKind : (selKind || (kinds.length > 1 ? kinds[kinds.length - 1] : siteKind));
  const { spec: registry, error, reload } = useCovenantSpec(kind);
  const historical = row?.legacy;
  const available = registry || (error && row ? UNAVAILABLE_SPEC : null);
  const kindSpec = useMemo(() => available && ({
    ...available, versions: versionsForRow(available.versions, { legacy: historical }),
  }), [available, historical]);
  const [pick, setPick] = useState(0);
  const [focus, setFocus] = useState({ c: null, line: 0 });
  const redeem = row?.redeem_hex || row?.current_coin?.redeem_hex || '';
  const versions = kindSpec?.versions || UNAVAILABLE_SPEC.versions;
  const compilerMatches = kindSpec?.silverc_sha256 === SILVERC_PIN;
  const matched = useMemo(() => (row && compilerMatches ? matchContract(versions, redeem, row.template_hash) : null), [row, versions, redeem, compilerMatches]);
  const coin = useInstanceEvidence(row, kindSpec, matched, KASPA_API, SILVERC_PIN);
  const legacyHit = coin;
  const byHash = row?.template_hash ? versions.findIndex((v) => v.template_hash === row.template_hash) : -1;
  const vIdx = matched ? versions.indexOf(matched.version) : legacyHit.version ? versions.indexOf(legacyHit.version) : byHash >= 0 ? byHash : row?.legacy ? Math.max(0, versions.findIndex((v) => v.legacy)) : pick;
  const ver = versions[vIdx] || null;
  const contract = matched?.contract || ver;
  const registryChecked = compilerMatches && !registryBuildIssue(contract);
  const spec = registryChecked ? contract?.spec : null;
  const history = coin;
  const daaNow = useDaaNow();
  const eventListing = useEventListing(row, siteKind);
  const deadlines = useMemo(() => {
    const out = {};
    for (const [k, v] of Object.entries({ ...(row?.ctor_values || {}), ...(row?.state || {}) })) if (isDeadlineName(k) && Number(v) > 1e6) out[hn(k)] = daaUtc(v, daaNow);
    return out;
  }, [row, daaNow]);
  const linked = [...(ver?.linked || []), ...(kindSpec?.linked || [])];
  const phases = { ...(spec?.phases || {}) };
  const chess = kind === 'chess' && row ? chessGameFee(row, chessTable) : null;
  const owner = chess ? chess.recipient : row ? feeOwnerOf(row, registryChecked ? kindSpec : null) : (kindSpec?.fee?.owner_pk_hex || '');
  const keyValues = useMemo(() => {
    const out = {};
    const st = row?.state || {};
    const cv = row?.ctor_values || {};
    for (const [k, v] of Object.entries({ ...cv, ...st })) if (isHex64(v) && !/^0+$/.test(v)) out[k] = v;
    return out;
  }, [row]);
  const onLine = (c) => (line) => { setFocus({ c: c.source_sha256, line }); document.getElementById('cd-source')?.setAttribute('open', ''); };
  // Older Chess indexes substituted gross deposits when they couldn't
  // observe the coin. In that case only use the transaction's own output.
  const measured = asSompi(coin.amount);
  const indexed = asSompi(row?.current_coin?.value_sompi);
  const valueSompi = chess && row.current_coin?.unspent !== true ? measured
    : chess && measured !== null && indexed !== null && indexed !== measured ? null
      : asSompi(row?.current_coin?.value_sompi ?? coin.amount);
  const unspent = !indexUnavailable && row?.current_coin?.unspent === true;
  const tvl = indexUnavailable ? null : asSompi(row?.tvl_sompi ?? (unspent ? valueSompi : null));
  const feeAccrued = row?.fee_accrued_sompi ?? row?.accrued_fee_sompi ?? null;
  const feeBps = chess ? chess.bps : row?.fee_bps ?? (registryChecked ? kindSpec?.fee?.default_bps : null);

  if (error && !row) return <div className="cd-wrap"><p className="cd-dim" role="status">{error}</p><button type="button" className="cd-btn" onClick={reload}>Retry source lookup</button></div>;
  if (!kindSpec) return <div className="cd-wrap"><p className="cd-dim">Reading the covenant spec</p></div>;

  // A fresh rebuild with this event's arguments can prove its output even
  // when the archive has no reference build. It never authenticates the
  // registry, associated programs, creator, fees or published rules.
  const legacyVerified = compilerMatches && !!legacyHit.version && legacyHit.version === ver && coin.match;
  const instanceVerified = !!(row && coin.match && ((registryChecked && matched) || legacyVerified));
  const templateVerified = registryChecked && linked.every(l => !registryBuildIssue(l));
  // no written explanation, only the code, the chain facts and what the creator wrote.
  const creatorText = String(eventListing?.description || eventListing?.summary || '').trim();
  const codeHex = redeem || ver?.pin_redeem_hex || (contract?.suffix_hex != null && contract?.prefix_hex != null ? `${contract.prefix_hex}${'00'.repeat(Number(contract.state_len || 0))}${contract.suffix_hex}` : '');
  const codeNote = !registryChecked ? 'Recorded bytes for comparison only. The published build remains unverified.' : redeem ? '' : ver?.pin_redeem_hex ? 'Built with the values the registry pins. Each event compiles its own values into the code.' : Number(contract?.state_len || 0) ? `The ${contract.state_len} state bytes are shown as zeros. Each coin carries its own state there.` : '';
  const sourceTarget = row ? coin.onchain || '' : (redeem ? p2shOf(redeem) : '');

  return (
    <div className="cd-wrap" data-covenant-details={kind}>
      <div className="cd-term">
        <div className="cd-head">
          <h3 className="cd-title">{title || kindSpec.title} <span className="cd-dim cd-mono">{contract?.contract || kindSpec.contract}</span></h3>
          {indexUnavailable && <p role="status">Last known position. The index has yet to confirm the current result and spend status.</p>}
          {error && <div role="status">{error} <button type="button" className="cd-btn" onClick={reload}>Retry source lookup</button></div>}
          <div className="cd-badges">
            {row ? <Badge ok={instanceVerified}>{instanceVerified ? 'Source matches output' : coin.loading ? 'Checking the chain' : 'Source not matched yet'}</Badge> : <Badge ok={templateVerified}>{templateVerified ? 'Verified source' : 'Source not verified'}</Badge>}
            {ver?.legacy ? <Badge tone="legacy">{ver?.create_closed ? 'Legacy (new instances closed)' : 'Legacy version'}</Badge> : null}
            {ver?.create_closed && !ver?.legacy ? <Badge tone="legacy">Closed to new instances</Badge> : null}
            {eventListing && !eventListing.house ? <Badge>{eventListing.source_verified ? 'Listing source recorded' : 'Event source not verified'}</Badge> : null}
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
          {legacyVerified && !registryChecked
            ? <p className="cd-dim" role="status">Only this event’s source and output matched. The registry reference build is unverified.</p>
            : <RegistryBuildNotice version={contract} compilerMatches={compilerMatches} />}
          {creatorText ? <><p className="cd-label">From the creator</p><p className="cd-creator">{creatorText}</p></> : null}
          {row ? <p className="cd-instance-line">
            {unspent ? 'Unspent output' : 'Recorded output'} <strong>{valueSompi === null ? 'Amount unavailable' : kasOfSompi(valueSompi)}</strong>
            {feeBps != null ? <> with a fixed fee of <strong>{Number(feeBps) / 100}%</strong></> : chess ? '. Game fee unavailable' : null}.
            {owner ? <span className="cd-fee-owner">
              {chess?.vault ? 'Fee vault hash' : 'Fee owner key'}{' '}
              <ChainId value={owner} kind={chess?.vault ? 'id' : 'pubkey'} label={chess?.vault ? 'Fee vault hash' : undefined} />
            </span> : null}
          </p> : null}
        </div>
      </div>

      <PublishedSource key={kind+':'+vIdx+':'+(row?.covenant_id||'')} legacy={{
        contract,redeem,compiler:kindSpec.silverc_sha256,verified:instanceVerified,
        lockMatched:coin.match, checkedSource:legacyVerified, registryChecked,
        programMatched:!!matched || legacyVerified, historyError:history.historyError||history.gap,
        showMore:history.showMore,loading:history.loading, retry:history.retry,
        steps:history.hops.slice().reverse().map((h,i)=>({
          ...h, txid:h.tx_id, label:h.isOrigin?'Created':i?'Transition':'Earliest',
        }))
      }}/>
      <EventListingSection listing={eventListing} keyValues={keyValues} />

      {row ? (
        <Section id="chain" title="Chain state">
          <KV rows={[
            ['covenant id', <span className="cd-mono cd-break" key="c">{row.covenant_id || 'not bound'}{row.covenant_id ? <Copy text={row.covenant_id} /> : null}</span>],
            [indexUnavailable ? 'last recorded coin' : 'current coin', <span key="t" className="cd-id-line"> <ChainId value={row.current_coin?.tx_id} kind="txid" />:{row.current_coin?.index ?? '?'}</span>, indexUnavailable ? 'spend status unavailable' : row.current_coin?.unspent === false ? 'spent' : unspent ? 'reported unspent by the node' : 'spend status unavailable'],
            row.current_coin?.address ? ['address', <ChainId key="a" value={row.current_coin.address} kind="address" />] : null,
            ['recorded amount', valueSompi === null ? 'Unavailable' : kasOfSompi(valueSompi)],
            tvl !== null ? ['value locked', kasOfSompi(tvl), row?.tvl_sompi != null ? 'reported by the event' : 'reported unspent'] : null,
            feeAccrued != null ? ['fee kept in the covenant', kasOfSompi(feeAccrued)] : null,
            feeBps != null ? ['fixed fee', `${Number(feeBps) / 100}% (${feeBps} basis points)`] : null,
            chess?.vault ? ['fee vault hash', <ChainId key="v" value={owner} label="Fee vault hash" />, 'recorded on the game'] :
            owner ? ['fee owner public key', <ChainId key="o" value={owner} kind="pubkey" />, 'configured fee recipient'] : null,
            ['genesis', <ChainId key="g" value={row.genesis_tx_id} kind="txid" />],
            ['code id', (row.template_hash || ver?.template_hash || ver?.pin_template_hash) ? <ChainId key="th" value={row.template_hash || ver?.template_hash || ver?.pin_template_hash} kind="script" /> : <span key="th">one compile per instance</span>, matched ? `matched: ${matched.contract.role === 'main' ? matched.contract.contract : matched.contract.role}` : legacyVerified ? 'matched: compiled from this source' : ''],
          ]} />
          <div className="cd-proof">
            <p className="cd-label">Proof chain</p>
            <ol>
              <li className={registryChecked ? 'cd-good' : 'cd-dim'}>
                {registryChecked ? 'The published build matches its registry record.' : 'The registry reference build is unverified. Individual event checks are separate.'}
              </li>
              <li className={matched || legacyVerified ? 'cd-good' : 'cd-dim'}>
                {matched ? 'The program bytes match the registered build. State size is ' + matched.contract.state_len + ' bytes.'
                  : legacyVerified ? 'The published source and exact event arguments reproduce the original funding output. The current program matches outside its declared state.'
                    : coin.loading ? 'Checking the source with the event arguments' : 'The source and program have not been matched for this output.'}
              </li>
              <li className={coin.match ? 'cd-good' : 'cd-dim'}>
                {coin.match ? 'The recorded script matches the accepted output lock ' + short(coin.computed.slice(4, -2), 10, 6) + '.'
                  : coin.loading ? 'Checking the recorded output' : coin.error || coin.historyError || 'The recorded lock could not be matched to the script.'}
              </li>
            </ol>
            {!instanceVerified && !coin.loading ? <button className="cd-btn" type="button" onClick={coin.retry}>Retry verification</button> : null}
          </div>
          {Object.keys(row.state || {}).length ? <><p className="cd-label">Recorded state fields</p><KV rows={stateRows(row, spec, phases, daaNow)} /></> : null}
          {row.ctor_values && Object.keys(row.ctor_values).length ? <><p className="cd-label">Constructor values</p><KV rows={Object.entries(row.ctor_values).map(([k, v]) => (isDeadlineName(k) && Number(v) > 1e6 ? [hn(k), <span key={k}>{daaUtc(v, daaNow)}</span>, ''] : [hn(k), <span className="cd-mono cd-break" key={k}>{String(typeof v === 'object' ? JSON.stringify(v) : v)}</span>, '']))} /></> : null}
        </Section>
      ) : null}

      {codeHex ? (
        <Section id="compiled" title="Compiled code">
          <CompiledCode hex={codeHex} name={contract?.contract || kindSpec.contract || kind} compiler={kindSpec.silverc_sha256 || 'Unknown'} hash={row?.template_hash || ver?.template_hash || ver?.pin_template_hash || ''} hashLabel={registryChecked ? 'Code hash' : 'Reported code hash'} note={codeNote} entryNames={registryChecked ? Object.keys(contract?.abi || {}) : []} />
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
            <LazyDetails key={`${l.role}-${i}`} summary={<>{l.role}: <span className="cd-mono">{l.contract || l.spec?.contract}</span> <Badge ok={compilerMatches && !registryBuildIssue(l)}>{compilerMatches && !registryBuildIssue(l) ? 'verified' : 'unverified'}</Badge></>}>
              {codeOf(l) ? <CompiledCode hex={codeOf(l)} name={l.contract || l.role} compiler={kindSpec.silverc_sha256 || 'Unknown'} hash={l.template_hash || l.compiled_template_hash || ''} /> : null}
              <SourceBlock c={l} focusLine={focus.c === l.source_sha256 ? focus.line : 0} />
            </LazyDetails>
          ))}
        </Section>
      ) : null}

      {contract ? (
        <Section id="source" title="SilverScript source">
          <ul className="cd-checklist">{(Array.isArray(contract.checks) ? contract.checks.filter(Boolean) : []).map((c, i) => <li key={i} className={c.ok === true ? 'cd-good' : 'cd-bad'}>{visitorWords(c.check)}{c.got ? <span className="cd-dim cd-mono"> {short(c.got, 12, 6)}</span> : null}</li>)}</ul>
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
                  <span>{h.isOrigin ? 'Created' : n !== 0 ? 'Previous output' : indexUnavailable ? 'Last recorded output' : 'Current output'} #{h.index}<br/>{h.value !== null ? kasOfSompi(h.value) : 'Amount unavailable'}<br/>{h.inputs} in, {h.outputs} out</span>
                  <span className="cd-dim">{h.time ? new Date(h.time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : ''}</span>
                </li>
              ))}
            </ol>
          ) : null}
          {history.loading ? <p className="cd-dim">Reading the chain</p> : null}
          {history.historyError || history.gap ? <p className="cd-dim">{history.historyError || history.gap}</p> : null}
          {history.showMore && !history.loading && !history.historyError ? <button className="cd-btn" type="button" onClick={history.showMore}>Load earlier outputs</button> : null}
          {history.capped ? <p>Showing the latest 60 linked outputs.</p> : null}
        </Section>
      ) : game ? (
        <Section id="listing" title="Instances on chain">
          <p>{(game.waiting || []).length} waiting, {(game.active || []).length} live, {(game.finished || []).length} finished. Only coins the node shows unspent with a covenant id are listed.</p>
        </Section>
      ) : null}

      <Section id="verify" title="Verify a source yourself" open={false}>
        <VerifyBox key={row?.covenant_id || kind} row={row} checkTarget={sourceTarget} />
      </Section>
    </div>
  );
}
