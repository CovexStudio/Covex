import { unsignedEventInteger } from './eventNumbers.js';

// daa.js - the Kaspa time <-> DAA score math, in one tested place.
//
// WHY THIS EXISTS. A covenant that has to open or close at a moment in the
// future cannot say "next Tuesday": the script engine has no clock. What it has
// is the DAA score, a monotonic counter of difficulty-adjusted blocks that every
// node agrees on. So "lock the deposit window until Tuesday 14:00" becomes "lock
// until DAA score N", and somebody has to turn one into the other. That
// conversion is the whole of this module.
//
// THE ASSUMPTION, STATED ONCE. Kaspa's current target is 10 blocks per second,
// so the DAA score advances by about 10 per second. Every figure this module
// returns is therefore an ESTIMATE: real block production drifts with hashrate,
// and the further out the target, the wider the error. Surfaces that render
// these numbers must say so; none of them may present an estimate as a promise.

/** Kaspa's current block-rate target. Used when WRITING locktimes in the calculator. */
export const DAA_PER_SECOND = 10;

/**
 * The one DAA rate for DISPLAY: every countdown, interval and UTC estimate of an
 * on-chain DAA score uses it, so the same score reads as the same moment on every
 * page. Measured on mainnet from two block headers 11.4 days apart (DAA 600,353,678
 * at 2026-11-23T14:23:52Z and DAA 610,216,189 at 2026-12-05T03:44:42Z): 9.9975 a second.
 * It used to be re-measured from listing reads 30 seconds apart, which moved by up to
 * a few percent between page loads and put the same 30 day deadline 48 minutes apart
 * on two tabs. observeDaa() now only records the live tip; the rate stays fixed.
 */
export const DEFAULT_MEASURED_DAA_PER_SECOND = 9.9975;

/** A known (DAA score, time) pair, used to place a DAA score in time before any live read. */
export const DAA_ANCHOR = Object.freeze({ daa: 610216189, ms: 1796442282729 });

const MIN_MEASURED_RATE = 9.5;
const MAX_MEASURED_RATE = 10.2;
const MAX_SAMPLE_SPAN_MS = 45 * 60_000;
const MAX_SAMPLES = 24;
const RATE_STORE = 'covex.daaRate.v2';

let measuredRate = DEFAULT_MEASURED_DAA_PER_SECOND;
const samples = [];

function readStoredRate() {
  try {
    if (typeof sessionStorage === 'undefined') return;
    const raw = sessionStorage.getItem(RATE_STORE);
    if (!raw) return;
    const o = JSON.parse(raw);
    // Only the last live tip is restored. The rate is fixed (see DEFAULT_MEASURED_DAA_PER_SECOND).
    const daa = Number(o?.daa);
    const at = Number(o?.at);
    if (Number.isFinite(daa) && daa > 0 && Number.isFinite(at) && at > 0) {
      samples.length = 0;
      samples.push({ daa, at });
    }
  } catch {
    /* private mode or parse error: keep the default */
  }
}

function storeRate() {
  try {
    if (typeof sessionStorage === 'undefined') return;
    const last = samples[samples.length - 1];
    sessionStorage.setItem(RATE_STORE, JSON.stringify({
      rate: measuredRate,
      daa: last?.daa || 0,
      at: last?.at || 0,
    }));
  } catch {
    /* ignore quota / private mode */
  }
}

readStoredRate();

/** The rate every countdown and UTC estimate must use. */
export function getDaaRate() {
  return measuredRate;
}

/**
 * Pin or restore the measured rate. Pass null to reset to the default and
 * drop samples (tests). Production code should call observeDaa() instead.
 */
export function setMeasuredDaaRate(rate) {
  if (rate == null) {
    measuredRate = DEFAULT_MEASURED_DAA_PER_SECOND;
    samples.length = 0;
    return measuredRate;
  }
  const n = Number(rate);
  if (Number.isFinite(n) && n >= MIN_MEASURED_RATE && n <= MAX_MEASURED_RATE) {
    measuredRate = n;
    storeRate();
  }
  return measuredRate;
}

/**
 * Record a fresh virtual_daa_score from the index and, once enough time has
 * passed, refresh the measured rate from the oldest and newest samples.
 */
export function observeDaa(daa, nowMs = Date.now()) {
  const n = Number(daa);
  const t = Number(nowMs);
  if (!Number.isFinite(n) || n <= 0 || !Number.isFinite(t)) return measuredRate;
  const last = samples[samples.length - 1];
  if (last) {
    if (t < last.at || n < last.daa) return measuredRate;
    if (n === last.daa || t - last.at < 400) return measuredRate;
  }
  samples.push({ daa: n, at: t });
  const cutoff = t - MAX_SAMPLE_SPAN_MS;
  while (samples.length > 2 && samples[0].at < cutoff) samples.shift();
  while (samples.length > MAX_SAMPLES) samples.shift();
  if (samples.length < 2) {
    storeRate();
    return measuredRate;
  }
  // The rate is not re-measured from these samples: reads seconds apart are too noisy
  // for a 30 day estimate. The newest sample is the live tip for daaClockBase().
  storeRate();
  return measuredRate;
}

/** The newest live (DAA score, time) reading, or DAA_ANCHOR before any read. */
export function daaClockBase() {
  const last = samples[samples.length - 1];
  return last && last.daa > 0 && last.at > 0 ? { daa: last.daa, ms: last.at } : DAA_ANCHOR;
}

/** The one DAA score to time conversion: Unix ms when `daa` is (or was) reached, an estimate. */
export function msOfDaa(daa, base = daaClockBase(), rate = getDaaRate()) {
  const n = Number(daa);
  if (!Number.isFinite(n) || !base || !Number.isFinite(Number(base.daa)) || !Number.isFinite(Number(base.ms))) return null;
  return Math.round(Number(base.ms) + ((n - Number(base.daa)) / rate) * 1000);
}

/** The inverse: the DAA score expected at Unix ms `ms`. */
export function daaOfMs(ms, base = daaClockBase(), rate = getDaaRate()) {
  const t = Number(ms);
  if (!Number.isFinite(t) || !base) return null;
  return Math.round(Number(base.daa) + ((t - Number(base.ms)) / 1000) * rate);
}

/**
 * A DAA span as a length of time at the one display rate: "30 days", "1 day 4 h",
 * "5 h 30 min", "12 min". Intervals and windows use it everywhere so a check-in
 * interval never reads "30 days 7 h" on one tab and "about 30 days" on another.
 */
export function spanText(daa) {
  const s = Math.round(Number(daa) / getDaaRate());
  if (!Number.isFinite(s)) return '';
  if (s <= 0) return 'now';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d >= 2) return `${d} days${h ? ` ${h} h` : ''}`;
  if (d === 1) return `1 day${h ? ` ${h} h` : ''}`;
  if (h) return `${h} h ${String(m).padStart(2, '0')} min`;
  if (m) return `${m} min ${String(sec).padStart(2, '0')} s`;
  return `${sec} s`;
}

/** Tick a listed DAA score forward at the measured rate. */
export function tickDaa(base, fetchedAtMs, nowMs = Date.now(), rate = getDaaRate()) {
  const b = Number(base);
  if (!Number.isFinite(b) || b <= 0) return null;
  const dt = Math.max(0, (Number(nowMs) - Number(fetchedAtMs)) / 1000);
  return Math.floor(b + dt * rate);
}

/**
 * The locktime discriminator, straight from the consensus rule:
 *   locktime <  500_000_000_000 -> interpreted as a DAA SCORE
 *   locktime >= 500_000_000_000 -> interpreted as a UNIX TIMESTAMP in ms
 * A DAA-based lock therefore has to stay under this number, which at 10 BPS is
 * roughly 1,585 years of block production away, so it is not a limit anyone hits
 * by accident. It IS a limit you hit instantly by pasting a millisecond
 * timestamp into a field that wanted a DAA score, which is the mistake this
 * constant exists to catch.
 */
export const LOCKTIME_THRESHOLD = 500_000_000_000;

/** True when this value would be read as a DAA score rather than a timestamp. */
export function isDaaLocktime(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n < LOCKTIME_THRESHOLD;
}

/** How a covenant would interpret this locktime: 'daa' | 'timestamp' | null. */
export function locktimeKind(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return n < LOCKTIME_THRESHOLD ? 'daa' : 'timestamp';
}

/**
 * THE CORE FORMULA, in both directions.
 *
 *   estimated_DAA = current_DAA + (seconds_from_now * DAA_PER_SECOND)
 *
 * Fractional seconds are floored: a DAA score is a whole number of blocks, and
 * rounding UP would produce a lock that opens marginally later than the operator
 * asked for, which is the safer direction only for deadlines, not for windows.
 * Flooring is the honest reading of "at least this many blocks have passed".
 */
export function daaFromSeconds(currentDaa, secondsFromNow) {
  const cur = Number(currentDaa);
  const secs = Number(secondsFromNow);
  if (!Number.isFinite(cur) || !Number.isFinite(secs)) return null;
  return Math.floor(cur + secs * DAA_PER_SECOND);
}

/**
 * Carry a real node reading forward to the present moment.
 *
 * The live "current DAA score" field is not a counter that runs on its own: it
 * is always this function of the LAST reading the node actually gave, so a slow
 * or skipped poll can never let the display drift away from the chain. Each new
 * reading replaces the anchor outright.
 *
 * Time only moves forward here. A clock that jumps backwards (a system time
 * correction, a laptop resuming from sleep with a stale timestamp) would
 * otherwise walk the score DOWN, which is not a thing a block count does; the
 * anchor is returned unchanged instead. Returns null on unusable input rather
 * than a plausible wrong number.
 */
export function extrapolateDaa(anchorDaa, anchorAtMs, nowMs) {
  // Number(null) and Number('') are both 0, which is FINITE, so a missing
  // anchor timestamp would otherwise be read as the epoch and extrapolate to a
  // score tens of billions too high. Reject the empty shapes before coercing.
  for (const v of [anchorDaa, anchorAtMs, nowMs]) {
    if (v == null || v === '' || typeof v === 'boolean') return null;
  }
  const daa = Number(anchorDaa);
  const at = Number(anchorAtMs);
  const now = Number(nowMs);
  if (!Number.isFinite(daa) || !Number.isFinite(at) || !Number.isFinite(now)) return null;
  const elapsedSec = Math.max(0, (now - at) / 1000);
  return Math.floor(daa) + Math.floor(elapsedSec * DAA_PER_SECOND);
}

/**
 * The displayed score, held MONOTONIC across re-anchors.
 *
 * Measured on the live site: the extrapolation runs at exactly the 10 BPS
 * target, but the real chain produces slightly fewer blocks than that, so by the
 * time the next reading lands the display has over-run it by roughly 60 to 140.
 * Re-anchoring on that reading made the number visibly jump BACKWARDS, and a
 * block count that counts down is simply wrong on its face: DAA only increases.
 *
 * So a fresh reading is allowed to correct the score UPWARD immediately (that is
 * the chain outpacing the estimate, real news), but never downward. When the
 * estimate has over-run, the display HOLDS while the chain catches up, and
 * resumes ticking once the extrapolation passes the held value again. The error
 * this can carry is bounded by the over-run of one poll interval, which is well
 * inside what the panel already calls an estimate, and it costs the one thing a
 * counter must never do.
 *
 * @param {number|null} shown - the value currently on screen (null on first paint)
 * @param {number|null} next - the freshly extrapolated value
 * @returns {number|null} the value to display
 */
export function monotonicDaa(shown, next) {
  if (next == null || !Number.isFinite(Number(next))) return shown ?? null;
  if (shown == null || !Number.isFinite(Number(shown))) return Number(next);
  return Math.max(Number(shown), Number(next));
}

/** The inverse: how many seconds separate two DAA scores (may be negative). */
export function secondsBetweenDaa(currentDaa, targetDaa, rate = DAA_PER_SECOND) {
  const cur = Number(currentDaa);
  const tgt = Number(targetDaa);
  const r = Number(rate);
  if (!Number.isFinite(cur) || !Number.isFinite(tgt) || !Number.isFinite(r) || r <= 0) return null;
  return (tgt - cur) / r;
}

/**
 * The wall-clock moment a DAA score is expected to arrive, as a Unix ms
 * timestamp. `nowMs` is injected rather than read from the clock so this stays
 * a pure function (and so tests do not have to freeze time).
 */
export function timestampForDaa(currentDaa, targetDaa, nowMs, rate = DAA_PER_SECOND) {
  const secs = secondsBetweenDaa(currentDaa, targetDaa, rate);
  if (secs == null || !Number.isFinite(Number(nowMs))) return null;
  return Math.round(Number(nowMs) + secs * 1000);
}

/**
 * Seconds from now to an absolute Unix ms timestamp.
 *
 * Number(null) and Number('') are both 0, which is FINITE, so the guard below
 * used to pass an unparsed moment straight through and answer "-1,786,832,836
 * seconds", i.e. the epoch. The calculator's "At" tab hands this parseWhen()'s
 * output directly, and parseWhen returns null for an empty or unparseable
 * field, so an empty box produced a confident negative ten-digit DAA score, a
 * 1970 moment and an enabled copy button, and the empty state that exists for
 * exactly this case could never render. Reject the empty shapes before
 * coercing, the same way extrapolateDaa does.
 */
export function secondsUntil(targetMs, nowMs) {
  for (const v of [targetMs, nowMs]) {
    if (v == null || v === '' || typeof v === 'boolean') return null;
  }
  const t = Number(targetMs);
  const n = Number(nowMs);
  if (!Number.isFinite(t) || !Number.isFinite(n)) return null;
  return (t - n) / 1000;
}

/**
 * The "Reads as" sentence for a locktime value: what the script engine would
 * make of it, and why.
 *
 * THREE answers, not two. The panel rendered a binary ternary on
 * kind === 'daa', so every value locktimeKind REJECTS (a negative score, a
 * NaN) fell through to the timestamp branch and was explained with "because it
 * is at or above 500,000,000,000" - a claim that is arithmetically false about
 * a negative number, printed in the panel people copy locktimes out of.
 */
export function locktimeReading(value) {
  const kind = locktimeKind(value);
  if (kind === 'daa') {
    return { kind, label: 'a DAA score', why: `, because it is under ${formatNumber(LOCKTIME_THRESHOLD)}` };
  }
  if (kind === 'timestamp') {
    return {
      kind,
      label: 'a millisecond timestamp',
      why: `, because it is at or above ${formatNumber(LOCKTIME_THRESHOLD)}. A DAA lock must stay below it.`,
    };
  }
  return {
    kind: null,
    label: 'not a usable locktime',
    why: '. A locktime must be a whole number of zero or more, and this value is not one.',
  };
}

/**
 * Accept the three shapes a developer actually pastes and normalise to Unix ms:
 * an ISO datetime, Unix SECONDS, or Unix MILLISECONDS. Seconds and milliseconds
 * are told apart by magnitude: any plausible current-era value in seconds is far
 * below the ms threshold, so a value under 100_000_000_000 (year 5138 in
 * seconds) is read as seconds.
 */
export const SECONDS_MS_BOUNDARY = 100_000_000_000;

export function parseWhen(input) {
  if (input == null) return null;
  const raw = String(input).trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return null;
    return n < SECONDS_MS_BOUNDARY ? Math.round(n * 1000) : Math.round(n);
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Thousand separators, so a ten-digit DAA score can be read at a glance. */
export function formatNumber(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '';
  return Math.round(v).toLocaleString('en-US');
}

/**
 * A duration in words, largest two units only ("3 days 4 hours"). Negative
 * durations read as "in the past", never as a negative day count.
 */
export function formatDuration(totalSeconds) {
  const s = Number(totalSeconds);
  if (!Number.isFinite(s)) return '';
  if (s < 0) return 'in the past';
  const units = [
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
    ['second', 1],
  ];
  const parts = [];
  let rest = Math.floor(s);
  for (const [name, size] of units) {
    const count = Math.floor(rest / size);
    rest -= count * size;
    if (count > 0) parts.push(`${count} ${name}${count === 1 ? '' : 's'}`);
    if (parts.length === 2) break;
  }
  return parts.length ? parts.join(' ') : '0 seconds';
}

/** UTC, always: a covenant deadline discussed in local time is a bug factory. */
export function formatUtc(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || Math.abs(n) > 8640000000000000) return '';
  // Strip ANY millisecond part, not just '.000': a moment derived from Date.now()
  // almost never lands on a whole second, and leaving '.758Z' on the end of a
  // covenant deadline reads as noise.
  return new Date(n).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}


const UTC_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * A short UTC estimate for a wall-clock moment, used as the secondary line
 * next to an on-chain DAA target. Never names a city or a visitor timezone.
 */
export function formatUtcEstimate(when) {
  const n = Number(when);
  if (!Number.isFinite(n) || n <= 0) return '';
  const ms = n < 1e12 ? n * 1000 : n;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `about ${d.getUTCDate()} ${UTC_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hh}:${mm} UTC`;
}

/** Primary label for an on-chain DAA target. */
export function formatDaaTarget(targetDaa) {
  const n = unsignedEventInteger(targetDaa);
  if (n) return 'DAA score ' + n.toLocaleString('en-US');
  // Calculated projections may be fractional. Imported integer strings must be exact.
  return typeof targetDaa === 'number' && targetDaa >= 1 && targetDaa < Number.MAX_SAFE_INTEGER
    ? 'DAA score ' + formatNumber(targetDaa) : '';
}

/**
 * Primary DAA target plus a secondary UTC estimate from the measured DAA rate
 * (the same rate every countdown uses).
 * `nowMs` is injected so tests stay pure.
 */
export function formatDaaDeadline(targetDaa, currentDaa, nowMs = Date.now(), rate = getDaaRate()) {
  const daa = formatDaaTarget(targetDaa);
  if (!daa) return { daa: '', utc: '', line: '' };
  const cur = Number(currentDaa);
  const ms = Number.isSafeInteger(cur) && cur > 0 && Number(targetDaa) <= Number.MAX_SAFE_INTEGER && rate > 0 && Number.isFinite(rate)
    ? timestampForDaa(cur, targetDaa, nowMs, rate) : null;
  const utc = ms != null && ms >= 1e12 && ms <= 253402300799999 ? formatUtcEstimate(ms) : '';
  return { daa, utc, line: utc ? `${daa} (${utc})` : daa };
}


/**
 * Visitor-facing clock time in the browser's own timezone (Intl).
 * Never names an operator city or a zone such as UTC.
 * Pass locale or timeZone only in tests; the site uses the visitor default.
 */
export function formatLocalClock(when, { locale, timeZone } = {}) {
  const n = Number(when);
  if (!Number.isFinite(n) || n <= 0) return '';
  const ms = n < 1e12 ? n * 1000 : n;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const opts = {};
  if (timeZone) opts.timeZone = timeZone;
  const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric', ...opts }).format(d);
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...opts }).format(d);
  return `${date} at ${time} your time`;
}


/**
 * The ready-to-paste line. `label` is a human note for the comment; it is
 * stripped of anything that could break out of the line comment.
 *
 * `tx.daa`, NOT `tx.locktime`. The compiler on the box was upgraded to silverc
 * v1.0.0 on 2026-09-11, and v1 renamed this field. Verified against the live
 * endpoint on the day of the change:
 *
 *   require(tx.daa >= 487234567);      compiles, 29 bytes
 * require(tx.locktime >= 487234567); "unsupported feature: field access on
 *                                       transaction introspection"
 *
 * There is no spelling both compilers accept, so this line and the binary are
 * COUPLED: whoever rolls the binary back must roll this back with it, or the
 * calculator hands every visitor a line that cannot compile. That is the whole
 * reason this comment names the version rather than just the field.
 */
export function silverScriptSnippet(daaScore, label) {
  const score = formatNumber(daaScore).replace(/,/g, '');
  const note = String(label || '').replace(/[\r\n]+/g, ' ').trim();
  return `require(tx.daa >= ${score});${note ? `   // estimated DAA for ${note}` : ''}`;
}

/** The presets the UI offers, in seconds. */
export const PRESETS = [
  { label: '+1 hour', seconds: 3600 },
  { label: '+1 day', seconds: 86400 },
  { label: '+3 days', seconds: 259200 },
  { label: '+7 days', seconds: 604800 },
  { label: '+30 days', seconds: 2592000 },
];
