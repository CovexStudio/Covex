// oracleFeed.js (Studio). An oracle feed is one more part of a project, added next to its contracts,
// coins and site. It is not a kind and not a preset: the creator names the source, what is attested,
// the signer keys, how many must agree and how often the source updates. Covex knows no signer.
//
// The record keeps one declared attester per signer (the field the platform already stores and the
// site SDK already reads). Which signers belong to one feed, how many must agree and the update
// cadence ride in each attester's plain-words format line, so a project made before this step loads
// as one single-signer feed per attester and nothing about the record changes.
export const FEED_MAX_SIGNERS = 8; // the record keeps at most 8 attesters in all
const NAME = /^[a-z0-9][a-z0-9_-]{0,23}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const PATH = /^(?:[A-Za-z0-9_-]{1,40})(?:\.[A-Za-z0-9_-]{1,40}){0,7}$/;
const TAG_AT_END = /\s?\(feed ([a-z0-9][a-z0-9_-]*), signer (\d+) of (\d+), (\d+) needed, (?:every (\d+) s|no schedule)\)$/;
export const WHAT_MAX = 100;
export const BATCH_BLANK = Object.freeze({ proof_field: 'proof', index_field: '', root_field: 'root', root_signature_field: '', leaf_tag: '00', node_tag: '01', root_signed_as: 'raw' });

export function blankSigner() { return { key: '', source: '', signaturePath: '' }; }
export function blankFeed() {
  return {
    name: '', what: '', sourceUrl: '', itemsPath: '', messagePath: 'message', signaturePath: 'signature',
    hash: 'blake2b256', prefix: '', separator: '', every: '', threshold: 1,
    signers: [blankSigner()], batchOn: false, batch: { ...BATCH_BLANK },
  };
}

const cleanKey = (k) => String(k || '').trim().toLowerCase().replace(/^0x/, '');
const httpsOk = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && !x.username && !x.password && (!x.port || x.port === '443') && x.hostname.includes('.') && !/^[\d.]+$/.test(x.hostname) && !x.hostname.startsWith('['); } catch { return false; } };

/** The label of signer i (0 based) of a feed: the feed's own name when it has one signer. */
export function signerLabel(feed, i) { return feed.signers.length === 1 ? feed.name : `${feed.name}-${i + 1}`; }

/** A sentence when the feed cannot be saved yet, else an empty string. */
export function feedProblem(feed) {
  const f = feed || {};
  if (!NAME.test(String(f.name || ''))) return 'Name the feed with 1 to 24 lowercase letters, digits, dash or underscore.';
  const n = (f.signers || []).length;
  if (n < 1) return `Feed ${f.name} needs at least one signer key.`;
  if (n > FEED_MAX_SIGNERS) return `A project holds at most ${FEED_MAX_SIGNERS} signer keys in all.`;
  for (const [i, s] of f.signers.entries()) {
    if (!HEX64.test(cleanKey(s.key))) return `Signer ${i + 1} of ${f.name} is a 32 byte key written as 64 hex characters.`;
    if (s.source && !httpsOk(String(s.source).trim())) return `The own source of signer ${i + 1} of ${f.name} must be a public https address.`;
    if (s.signaturePath && !PATH.test(String(s.signaturePath).trim())) return `The signature path of signer ${i + 1} of ${f.name} is dotted names, such as proof.sig.`;
  }
  if (new Set(f.signers.map((s) => cleanKey(s.key))).size !== n) return `Feed ${f.name} lists the same key twice.`;
  const m = Number(f.threshold);
  if (!Number.isInteger(m) || m < 1 || m > n) return `How many must agree is a whole number from 1 to ${n}.`;
  if (f.sourceUrl && !httpsOk(String(f.sourceUrl).trim())) return `The source of ${f.name} must be a public https address.`;
  if ((f.itemsPath && !PATH.test(f.itemsPath)) || !PATH.test(f.messagePath || '') || !PATH.test(f.signaturePath || '')) return `The paths of ${f.name} are dotted names or indexes, such as data.items or round.signature.`;
  if (!['blake2b256', 'sha256'].includes(f.hash)) return 'The signers sign blake2b256 or sha256 of the message.';
  if (f.every !== '' && f.every !== undefined && f.every !== null && !(Number.isInteger(Number(f.every)) && Number(f.every) >= 1 && Number(f.every) <= 31536000)) return 'How often it updates is a whole number of seconds, or empty for no fixed schedule.';
  if (String(f.what || '').length > WHAT_MAX) return `What is attested is at most ${WHAT_MAX} characters.`;
  if ((f.prefix || '').length > 120 || [...(f.separator || '')].length > 1) return 'The prefix is at most 120 characters and the separator one character.';
  return '';
}

/** The first problem across the list, counting the shared limit on signer keys and unique names. */
export function feedsProblem(feeds) {
  const list = feeds || [];
  const names = new Set();
  let total = 0;
  for (const f of list) {
    const why = feedProblem(f);
    if (why) return why;
    if (names.has(f.name)) return `Two feeds are named ${f.name}.`;
    names.add(f.name);
    total += f.signers.length;
  }
  if (total > FEED_MAX_SIGNERS) return `A project holds at most ${FEED_MAX_SIGNERS} signer keys in all. These feeds use ${total}.`;
  const labels = new Set();
  for (const f of list) for (let i = 0; i < f.signers.length; i++) { const l = signerLabel(f, i); if (labels.has(l)) return `Feed names collide on ${l}. Rename one.`; labels.add(l); }
  return '';
}

const tagOf = (f, i) => `(feed ${f.name}, signer ${i + 1} of ${f.signers.length}, ${Number(f.threshold)} needed, ${Number(f.every) >= 1 ? `every ${Number(f.every)} s` : 'no schedule'})`;

/** One declared attester per signer, in the shape the record stores. */
export function feedsToAttesters(feeds) {
  const out = [];
  for (const f of feeds || []) {
    f.signers.forEach((s, i) => {
      const a = {
        label: signerLabel(f, i), pubkey: cleanKey(s.key), hash: f.hash,
        source_url: String(s.source || f.sourceUrl || '').trim(), items_path: String(f.itemsPath || '').trim(),
        message_field: String(f.messagePath || 'message').trim(), signature_field: String(s.signaturePath || f.signaturePath || 'signature').trim(),
        prefix: f.prefix || '', separator: f.separator || '',
        format: `${String(f.what || '').trim()} ${tagOf(f, i)}`.trim(),
      };
      if (f.batchOn) a.batch = { ...BATCH_BLANK, ...f.batch };
      out.push(a);
    });
  }
  return out;
}

/** Groups declared attesters back into feeds. An attester made without this step is a one signer feed. */
export function attestersToFeeds(attesters) {
  const feeds = [];
  const byName = new Map();
  for (const a of attesters || []) {
    const fmt = String(a.format || '');
    const m = TAG_AT_END.exec(fmt);
    const what = (m ? fmt.slice(0, m.index) : fmt).trim();
    const batch = a.batch ? { ...BATCH_BLANK, ...a.batch } : null;
    const signer = { key: a.pubkey || '', source: '', signaturePath: '' };
    if (!m) {
      feeds.push({ ...blankFeed(), name: a.label, what, sourceUrl: a.source_url || '', itemsPath: a.items_path || '', messagePath: a.message_field || 'message', signaturePath: a.signature_field || 'signature', hash: a.hash || 'blake2b256', prefix: a.prefix || '', separator: a.separator || '', signers: [signer], threshold: 1, every: '', batchOn: !!batch, batch: batch || { ...BATCH_BLANK } });
      continue;
    }
    const [, name, idx, , need, every] = m;
    let f = byName.get(name);
    if (!f) {
      f = { ...blankFeed(), name, what, sourceUrl: a.source_url || '', itemsPath: a.items_path || '', messagePath: a.message_field || 'message', signaturePath: a.signature_field || 'signature', hash: a.hash || 'blake2b256', prefix: a.prefix || '', separator: a.separator || '', signers: [], threshold: Number(need), every: every ? Number(every) : '', batchOn: !!batch, batch: batch || { ...BATCH_BLANK }, _order: [] };
      byName.set(name, f); feeds.push(f);
    }
    if ((a.source_url || '') !== f.sourceUrl) signer.source = a.source_url || '';
    if ((a.signature_field || 'signature') !== f.signaturePath) signer.signaturePath = a.signature_field || '';
    f._order.push([Number(idx), signer]);
  }
  for (const f of feeds) if (f._order) { f.signers = f._order.sort((x, y) => x[0] - y[0]).map((p) => p[1]); delete f._order; }
  return feeds;
}

const ident = (s) => String(s).replace(/[^A-Za-z0-9]/g, '_');

/** The pieces that read the feed, for the creator to put into their own contract: the constructor values
 * to add, the entry parameters to add, and the lines for the entry. One signature per signer, each checked
 * against a key fixed when you compile, and the number you chose required. Nothing here is a whole contract. */
export function readingParts(feed) {
  const f = feed;
  const n = f.signers.length;
  const m = Number(f.threshold);
  const id = ident(f.name);
  const digest = f.hash === 'sha256' ? 'sha256' : 'blake2b';
  const ck = (i) => `checkMsgSig(${id}_sig${i + 1}, ${digest}(${id}_msg), pubkey(${id}_key${i + 1}))`;
  const lines = [];
  if (n === 1) lines.push(`require(${ck(0)});`);
  else if (m === n) f.signers.forEach((_, i) => lines.push(`require(${ck(i)});`));
  else {
    lines.push(`int ${id}_agreed = 0;`);
    f.signers.forEach((_, i) => lines.push(`if (${ck(i)}) { ${id}_agreed = ${id}_agreed + 1; }`));
    lines.push(`require(${id}_agreed >= ${m});`);
  }
  return {
    constructor: f.signers.map((_, i) => `byte[32] ${id}_key${i + 1}`),
    entry: [`byte[] ${id}_msg`, ...f.signers.map((_, i) => `datasig ${id}_sig${i + 1}`)],
    lines,
  };
}

/** The same parts as text to read or copy. */
export function readingSnippet(feed) {
  const p = readingParts(feed);
  const n = feed.signers.length;
  return [
    `// Feed ${feed.name}: ${feed.threshold} of ${n} signer${n === 1 ? '' : 's'} must sign. ${ident(feed.name)}_msg holds the exact bytes they signed.`,
    `// Add to your constructor: ${p.constructor.join(', ')}`,
    `// Add to your entry parameters: ${p.entry.join(', ')}`,
    '// Lines for your entry:',
    ...p.lines,
    '',
  ].join('\n');
}

/** The same feeds as plain words, for a review line. */
export function feedSummary(feed) {
  const n = feed.signers.length;
  const when = Number(feed.every) >= 1 ? `updates every ${Number(feed.every)} s` : 'no fixed schedule';
  return `${feed.name}: ${feed.threshold} of ${n} signer${n === 1 ? '' : 's'}, ${when}`;
}
