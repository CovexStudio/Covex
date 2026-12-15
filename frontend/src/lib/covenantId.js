// covenantId.js - the one place that knows what shape a covenant id can take.
//
// WHY THIS FILE EXISTS. The index stores covenant ids in TWO shapes and both are
// live right now:
//
//   c23935a160c343032cf209c7e07ee6e3c5211ed56919e479b34c07d149989c08     (bare tx hash)
//   19af318729e54aa9da3cdac7998daa99702f8131bf8bd0a793bf608c60672dd5:0   (outpoint)
//
// Measured against the live index on 2026-08-15: on a page of 100 funded rows,
// 96 to 98 carry the BARE shape and the rest carry ':0'. `GET /covenants/<id>`
// is an exact-id match, so guessing one shape and only that shape 404s on the
// majority of covenants. Two surfaces did exactly that, in opposite directions:
//
//   - The explorer search box rewrote every bare 64-hex paste to '<hash>:0',
//     so searching a covenant's own txid failed for ~96% of covenants while
//     pasting that same covenant's URL succeeded.
//   - The recovery-kit modal STRIPPED the ':0' before linking to /recover, so
//     the break-glass page reported "Covenant not found" for covenants whose
//     kit was open on screen at the time.
//
// The fix in both places is the same and lives here: never guess, ASK FOR BOTH.
// A caller tries the shapes in order and takes the first that resolves.

/** A Kaspa transaction hash on its own: exactly 64 hex characters. */
export const BARE_TX_HASH_RE = /^[0-9a-fA-F]{64}$/;

/** A covenant outpoint: a tx hash plus a decimal output index. */
export const OUTPOINT_RE = /^([0-9a-fA-F]{64}):(\d+)$/;

export const isBareTxHash = (s) => BARE_TX_HASH_RE.test(String(s || '').trim());

/**
 * Every id shape worth trying for a user-supplied covenant reference, in the
 * order to try them: what the user actually typed first, then the alternate
 * shape the index might have stored it under.
 *
 * A bare hash gives [hash, hash:0] - ':0' is the only index the deploy path
 * writes, so it is the one alternate worth a second request.
 * '<hash>:0' gives ['<hash>:0', hash] - the exact reverse.
 * Any other index ('<hash>:3') gives only itself: dropping a non-zero output
 * index would silently address a DIFFERENT outpoint, which is worse than a miss.
 * Anything that is not a tx reference at all gives only itself.
 */
export function covenantIdCandidates(id) {
  const t = String(id ?? '').trim();
  if (!t) return [];
  if (BARE_TX_HASH_RE.test(t)) {
    const lower = t.toLowerCase();
    return [lower, `${lower}:0`];
  }
  const m = OUTPOINT_RE.exec(t);
  if (m && m[2] === '0') {
    const lower = m[1].toLowerCase();
    return [`${lower}:0`, lower];
  }
  return [t];
}

/**
 * The covenant id a handler was ACTUALLY handed, or the fallback when it was
 * handed something that is not an id at all.
 *
 * WHY THIS EXISTS. `onClick={lookup}` binds a handler straight to the DOM, so
 * its first argument is the React synthetic click event, and String(event) is
 * "[object Object]". On /recover that shipped as a real request for
 * /covenants/%5Bobject%20Object%5D and a "Covenant not found, or it has no
 * recovery data on record" for covenants that plainly exist, while pressing
 * Enter in the same field with the same value worked. The break-glass page is
 * the last surface allowed to be wrong about whether a covenant exists.
 *
 * The same trap was already guarded by hand elsewhere in the tree (a Number()
 * coercion with a comment naming the click-event case), which is exactly the
 * duplication that lets one copy drift. This is the one place that decides
 * whether an argument is an id: anything that is not a string or a number is
 * not an id, it is a caller artifact, so the fallback wins.
 */
export function covenantIdArg(idArg, fallback = '') {
  const usable = typeof idArg === 'string' || typeof idArg === 'number';
  return String((usable ? idArg : fallback) ?? '').trim();
}

/**
 * Normalize whatever a human pasted into a covenant search box into the term
 * the search path should look for. Humans paste links and raw hashes constantly;
 * meet them where they are.
 *
 *   https://covex.studio/?search=foo        -> "foo"
 *   https://covex.studio/covenant/<id>%3A0  -> "<id>:0"
 *   <64-hex>                                -> "<64-hex>"  (lowercased, NOT suffixed)
 *
 * The bare hash is deliberately returned UNCHANGED except for case. It used to
 * come back as '<hash>:0', which is the single line that broke txid search for
 * the overwhelming majority of covenants; covenantIdCandidates now carries the
 * both-shapes knowledge instead, at the point where a lookup is actually made.
 */
export function normalizeSearchTerm(raw) {
  const q = String(raw ?? '').trim();
  if (!q) return q;
  // Pasted URL: pull the covenant id from /covenant/<id> or the ?search= param.
  if (/^https?:\/\//i.test(q)) {
    try {
      const u = new URL(q);
      const m = u.pathname.match(/\/covenant\/([^/?#]+)/i);
      if (m && m[1]) return decodeURIComponent(m[1]);
      const sp = u.searchParams.get('search') || u.searchParams.get('q');
      if (sp) return sp.trim();
    } catch {
      /* not a parseable URL, fall through */
    }
  }
  if (BARE_TX_HASH_RE.test(q)) return q.toLowerCase();
  return q;
}

/**
 * True when a Kaspa address is a SCRIPT address (P2SH), which is what a
 * covenant's OWN address is. A wallet address is not one, and neither is
 * anything that is not a Kaspa address at all.
 *
 * WHY THIS EXISTS. The explorer card's copy button hands out the covenant's own
 * address, and pasting that back into the search box beside it answered "No
 * covenants found for wallet". It could never have found one: that path queries
 * `creator=`, which matches `creator_addr`, and the indexer only ever writes a
 * P2PK WALLET there (backend crawler_creator_addr records "" for anything else,
 * precisely because a script address is not a deployer). So the one address the
 * explorer puts on the clipboard was the one address its own search could not
 * resolve, while the same covenant's txid resolved on the first try.
 *
 * The discriminator is the first character after the prefix. A Kaspa address
 * encodes its 8-bit version as the leading 5-bit bech32 group, so PubKey (0) and
 * PubKeyECDSA (1) both start 'q', and ScriptHash (8) starts 'p'.
 */
export const isScriptAddress = (s) => /^kaspa(?:test|dev|sim)?:p/i.test(String(s ?? '').trim());

/**
 * True when a search term addresses ONE covenant by id (so it belongs on the
 * exact-match detail endpoint) rather than being a keyword.
 *
 * A Kaspa address carries a ':' in its own prefix (kaspa:/kaspatest:), so the
 * caller must rule an address out first; this helper only answers the id question.
 */
export const looksLikeCovenantId = (s) => {
  const t = String(s ?? '').trim();
  return BARE_TX_HASH_RE.test(t) || t.includes(':');
};
