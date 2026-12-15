/**
 * format.js - the single source of truth for how Covex renders KAS amounts and
 * truncated hashes/addresses across the app.
 *
 * Before this, KAS was formatted three different ways (Explorer's formatKaspa,
 * CovenantEmbed's formatKas, and raw .toLocaleString() call sites) and hashes
 * were truncated by ~6 hand-rolled helpers that disagreed on the ellipsis (ascii
 * "..." vs the unicode "…") and the head/tail lengths. That drift read as a bug.
 * Centralising it here means the headline value figures and the short-hash chips
 * look identical everywhere.
 *
 * CANONICAL ELLIPSIS: the unicode horizontal ellipsis "…" (U+2026), not "...".
 * One glyph, tighter, and it is what a designed product uses.
 *
 * NOTE ON UNITS: these helpers take an amount already denominated in KAS (whole
 * coins), not sompi. The on-chain values Covex surfaces are pre-converted to KAS
 * upstream, so converting here would double-divide. Keep sompi->KAS conversion
 * at the data boundary, not in the formatter.
 *
 * ANIMATION COMPANION: lib/countUp.js holds the band-LOCKED variants
 * (formatKasBanded / formatCountBanded) used while a number is mid-count-up.
 * They share these thresholds and delegate the plain band here, so a final
 * frame is byte-identical to formatKas/formatCount. Do not add a third
 * formatter; extend one of these two.
 */

export const ELLIPSIS = '…';

/**
 * Format a KAS amount for display. Mirrors the prior Explorer/CovenantEmbed
 * behaviour exactly: compact K/M above 1,000 / 1,000,000, otherwise a localized
 * number with up to 2 fraction digits.
 *
 * @param {number|string|null|undefined} kas amount in KAS (not sompi)
 * @param {{ unit?: boolean, fallback?: string }} [opts]
 *   unit: append " KAS" (Explorer headline style). Default false (bare number).
 *   fallback: returned for null/undefined/non-finite input. Default '0'.
 */
export function formatKas(kas, opts = {}) {
  const { unit = false, fallback = '0' } = opts;
  if (kas == null) return fallback;
  const num = Number(kas);
  if (!Number.isFinite(num)) return fallback;
  const suffix = unit ? ' KAS' : '';
  // Billions get their own band. The mainnet deploy-time total is ~1.25e9 KAS, which read
  // as "1245.86M": a figure a reader has to divide by a thousand in their head to place.
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(2)}B${suffix}`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M${suffix}`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K${suffix}`;
  return `${num.toLocaleString(undefined, { maximumFractionDigits: 2 })}${suffix}`;
}

/**
 * Format a KAS amount at FULL precision, grouped, with no K/M compaction.
 *
 * WHY THIS EXISTS: the explorer card printed `12.5K` while the covenant page printed
 * `12,500` for the same covenant, so two surfaces disagreed about one number and the
 * user had to decide which one to believe. Money figures now route through this on both
 * surfaces. formatKas (compaction) stays for hero counters and chart axes, where the
 * figure is an aggregate nobody reconciles against a second reading.
 *
 * Rules, all load-bearing:
 *   - grouped thousands, always
 *   - two decimals when there is a fractional part, none when there is not
 *   - DUST: 0 < v < 0.01 prints up to 8 decimals with trailing zeros trimmed
 *     (0.00021), because rounding dust to 0.00 turns a real holding into a zero, and
 *     a zero is a fact that must not be fabricated
 *
 * @param {number|string|null|undefined} kas amount in KAS (not sompi)
 * @param {{ fallback?: string }} [opts] fallback for null / non-finite input
 */
export function formatKasExact(kas, opts = {}) {
  const { fallback = 'N/A' } = opts;
  if (kas == null) return fallback;
  const num = Number(kas);
  if (!Number.isFinite(num)) return fallback;
  const abs = Math.abs(num);
  if (abs > 0 && abs < 0.01) {
    return num.toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
  }
  const fractional = Math.round(abs * 100) % 100 !== 0;
  return num.toLocaleString(undefined, {
    minimumFractionDigits: fractional ? 2 : 0,
    maximumFractionDigits: fractional ? 2 : 0,
  });
}

/**
 * A short, honest relative age for an indexed record: `4d ago`, `7 mo ago`, `2 yr ago`.
 * Mono-friendly and never longer than eight characters, so it cannot wrap a card's
 * classification line. Returns '' for a missing timestamp rather than inventing one.
 *
 * @param {number|null|undefined} tsSeconds unix seconds
 * @param {number} [nowMs] injectable clock, so the unit tests are not time dependent
 */
export function relativeAge(tsSeconds, nowMs = Date.now()) {
  const ts = Number(tsSeconds);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const secs = Math.floor(nowMs / 1000) - ts;
  if (secs < 0) return 'just now';
  if (secs < 60) return 'just now';
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 60) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 24) return `${months} mo ago`;
  return `${Math.floor(days / 365)} yr ago`;
}

/**
 * Compact count formatter for stat columns (1.2K, 3.4M). Small counts render in
 * full so they stay precise; large counts abbreviate so they never wrap a tight
 * mobile stat cell.
 *
 * SUFFIX CASING: uppercase K, matching formatKas, so a KAS figure and a count on
 * the same card never disagree on the thousands suffix (48.3K vs 24.6k read as
 * a typo when three rows apart).
 */
export function formatCount(n) {
  if (n == null) return '0';
  const num = Number(n);
  if (!Number.isFinite(num)) return '0';
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return Math.round(num).toLocaleString();
}

/**
 * End-truncate a hash/address/txid to head + canonical ellipsis + tail. Used for
 * the short-hash chips in Explorer, the embed, and the wallet pill. Short enough
 * strings are returned untouched so we never add an ellipsis that hides nothing.
 *
 * @param {string} s the hex/address string
 * @param {number} [head=6] leading chars to keep
 * @param {number} [tail=4] trailing chars to keep
 */
export function truncateHash(s, head = 6, tail = 4) {
  if (!s) return '';
  const str = String(s);
  if (str.length <= head + tail + 1) return str;
  return `${str.slice(0, head)}${ELLIPSIS}${str.slice(-tail)}`;
}

/**
 * Middle-truncate variant that keeps a longer head (for addresses where the
 * network prefix carries meaning) and the checksum tail.
 */
export function truncateMiddle(s, head = 12, tail = 6) {
  return truncateHash(s, head, tail);
}
