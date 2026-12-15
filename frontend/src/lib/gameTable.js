// Reusable tables: one compiled contract family with fixed table rules (for example a clock
// length), from which a fresh game coin is opened per match (docs-drafts/CHESS_DESIGN.md,
// section 10). Studio groundwork, not mounted on any route yet. Neutral: no table names,
// pictures or games are built in here; a table is whatever a builder compiled and deployed.
//
// On UTXO one coin has one writer, so a table is not a shared coin. A table is the template
// hash of its opening contract. Every game opened from it is its own covenant id, carries its
// own deposit in state, and is listed under the table's template hash in Explore.
// Nothing here signs, fetches, builds a transaction or sends KAS.
import { daaToClockText } from './daaClock.js';
import { DAA_PER_SECOND } from './daaClock.js';

const HASH = /^[0-9a-f]{64}$/;

/** A table as stored: { templateHash, label, fixed: { name: value } }. Returns { ok, table | reason }. */
export function tableSpec(raw = {}) {
  const templateHash = String(raw.templateHash || raw.template_hash || '').trim().toLowerCase();
  if (!HASH.test(templateHash)) return { ok: false, reason: 'A table needs the 64 hex code hash of its opening contract.' };
  const fixed = {};
  for (const [k, v] of Object.entries(raw.fixed && typeof raw.fixed === 'object' ? raw.fixed : {})) {
    if (!/^[A-Za-z_]\w{0,47}$/.test(k)) return { ok: false, reason: `The fixed value name "${k}" is not a field name.` };
    const n = Number(v);
    if (!Number.isSafeInteger(n)) return { ok: false, reason: `${k} must be a whole number.` };
    fixed[k] = n;
  }
  return { ok: true, table: { templateHash, label: String(raw.label || '').trim(), fixed } };
}

/** The clock a table fixes, as text, when it fixes one in DAA (field clock_initial). */
export function tableClockText(table) {
  const daa = table?.fixed?.clock_initial;
  // covexbot 2026-11-30: a table setting is a nominal length (10 or 30 minutes), so it is
  // named at the 10 per second target, not the measured live rate (which printed 30:01).
  return Number.isSafeInteger(daa) && daa > 0 ? daaToClockText(daa, DAA_PER_SECOND) : '';
}

/**
 * The amount the opener picks for one game, in sompi. Any whole positive amount is allowed;
 * below the fee floor it is a warning, never a cap.
 */
export function openingAmount(sompi, { feeFloorSompi = 200000 } = {}) {
  let n;
  try { n = BigInt(String(sompi).trim()); } catch { return { ok: false, reason: 'Enter the amount in whole sompi.' }; }
  if (n <= 0n) return { ok: false, reason: 'The amount must be more than 0.' };
  const warnings = [];
  if (n < BigInt(feeFloorSompi)) warnings.push('This amount is close to the network fee for one transaction.');
  return { ok: true, sompi: n, warnings };
}

/** A join must put in exactly what the opener did. */
export function joinMatches(openSompi, joinSompi) {
  try { return BigInt(openSompi) > 0n && BigInt(openSompi) === BigInt(joinSompi); } catch { return false; }
}

/**
 * Games under a table from indexed rows { covenantId, templateHash, status, deposit, openedDaa }.
 * Keeps only rows of this table, newest first, and splits them for Explore.
 */
export function gamesOfTable(table, rows = []) {
  const mine = (Array.isArray(rows) ? rows : [])
    .filter((r) => String(r?.templateHash || '').toLowerCase() === table.templateHash && HASH.test(String(r?.covenantId || '').toLowerCase()))
    .sort((a, b) => Number(b.openedDaa || 0) - Number(a.openedDaa || 0));
  return {
    waiting: mine.filter((r) => r.status === 'waiting'),
    live: mine.filter((r) => r.status === 'live'),
    ended: mine.filter((r) => r.status === 'ended'),
  };
}

/** Checks the opening state of a new game against the table's fixed values. */
export function openingFitsTable(table, openingState = {}) {
  for (const [k, v] of Object.entries(table.fixed)) {
    if (Number(openingState[k]) !== v) return { ok: false, reason: `${k} must be ${v} at this table.` };
  }
  return { ok: true };
}
