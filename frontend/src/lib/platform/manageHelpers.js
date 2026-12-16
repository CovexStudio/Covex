// pure helpers of /studio/manage (a creator's own events).
import { p2pkLock } from './covenantKit.js';

const SOMPI = 100000000n;

/** KAS text ("1.25") to sompi. */
export function kasToSompi(text) {
  const t = String(text ?? '').trim();
  if (!/^\d+(\.\d{1,8})?$/.test(t)) throw new Error('Write an amount like 1.25 (up to 8 decimals).');
  const [a, b = ''] = t.split('.');
  return BigInt(a) * SOMPI + BigInt((b + '00000000').slice(0, 8));
}

/** A lock for an output: "me", a kaspa: address (P2PK or P2SH) is not decoded here, so a script hex. */
export function lockOf(to, myXonly) {
  const t = String(to || '').trim().toLowerCase();
  if (!t || t === 'me') return p2pkLock(myXonly);
  if (/^[0-9a-f]{64}$/.test(t)) return p2pkLock(t);
  if (/^(20[0-9a-f]{64}ac|aa20[0-9a-f]{64}87)$/.test(t)) return t;
  throw new Error('An output goes to your wallet (me), a 32 byte key, or a script public key in hex.');
}

/** Typed argument values from the form (strings) for one entry. Signatures are left for the wallet. */
export function argsFrom(entry, form) {
  const out = {};
  for (const p of entry.params) {
    if (p.type.kind === 'sig') continue;
    const raw = String(form[p.name] ?? '').trim();
    if (p.type.kind === 'int') {
      if (!/^-?\d+$/.test(raw)) throw new Error(`${p.name} is a whole number.`);
      out[p.name] = Number(raw);
    } else if (p.type.kind === 'bool') {
      out[p.name] = raw === 'true' || raw === '1';
    } else {
      out[p.name] = raw.toLowerCase().replace(/^0x/, '');
    }
  }
  return out;
}


// R4: the page asks the API for many coins at once. One shared queue keeps it to a few
// requests at a time and waits and tries again when the API answers 429 or 503.
export function makeQueue(limit = 2, { tries = 5, waitMs = 900, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let running = 0;
  const waiting = [];
  const next = () => {
    if (running >= limit || !waiting.length) return;
    running += 1;
    const { fn, resolve, reject } = waiting.shift();
    (async () => {
      for (let i = 0; ; i += 1) {
        try { return await fn(); } catch (e) {
          if (i + 1 >= tries || (e?.status !== 429 && e?.status !== 503)) throw e;
          await sleep(waitMs * (i + 1));
        }
      }
    })().then(resolve, reject).finally(() => { running -= 1; next(); });
  };
  return (fn) => new Promise((resolve, reject) => { waiting.push({ fn, resolve, reject }); next(); });
}

/** fetch JSON that throws with.status on a non 2xx answer, so the queue can retry 429s. */
export async function fetchJson(url, init) {
  const r = await fetch(url, init);
  if (!r.ok) { const e = new Error(`HTTP ${r.status}`); e.status = r.status; throw e; }
  return r.json();
}

/** "9 Dec 2026, 00:02 UTC" from unix seconds. */
export function utcDate(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return "";
  const d = new Date(n * 1000);
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()];
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()} ${mon} ${d.getUTCFullYear()}, ${hh}:${mm} UTC`;
}

/** Listed, as the event list sees the project. */
export function listState(project, holdsKas = null) {
  if (!project) return "";
  // A stored hidden flag from an old unlist is ignored. the creator's
  // own signed hide, allowed only while nobody else has put KAS in, keeps the event off Explore.
  if (project.creator_hidden_now === true) return "Off Explore, taken off by you";
  // an event none of whose coins holds KAS is not on Explore.
  if (holdsKas === false && project.listed_now !== false) return "Not on Explore, no coin holds KAS";
  return project.listed_now === false ? "Not on the list yet" : "Listed";
}

/**
 * The entry a spend form starts on: the obvious exit of the covenant (close, cancel, withdraw,
 * refund, reclaim or exit). When no entry is an obvious exit, or two are, there is no default and the
 * person chooses. Never the first entry only because it is first.
 */
export function defaultExit(names) {
  const list = Array.isArray(names) ? names.map(String) : [];
  const words = ['close', 'cancel', 'withdraw', 'refund', 'reclaim', 'exit'];
  for (const w of words) {
    const exact = list.filter((n) => n.toLowerCase() === w);
    if (exact.length === 1) return exact[0];
  }
  const prefixed = list.filter((n) => words.some((w) => n.toLowerCase().startsWith(w)));
  return prefixed.length === 1 ? prefixed[0] : '';
}

/** The request body of a check: the same signed spend with check_only set, so the server never submits it. */
export function checkBody(body) {
  const out = { ...body, check_only: true };
  if (out.check_only !== true) throw new Error('A check must never be sent to the network.');
  return out;
}

/** The note the signature request carries when it is only a check. Shown by Covex Wallet as the site's description. */
export const CHECK_ONLY_NOTE = 'This signature is for a check only. Covex will not send the transaction.';
