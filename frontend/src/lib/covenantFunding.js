// covenantFunding - the one place the UI decides what a covenant is holding, and whether we know.
//
// # Why this file exists
//
// `amount_kaspa` is the value the covenant-carrying output held when the crawler FIRST SAW IT. It
// is never decremented when the covenant is spent. `is_active` is not a funding signal either: the
// only automatic thing that clears it is a 30-day archival timer. Neither column has ever asked the
// chain anything.
//
// Measured on the live database on 2026-08-06: the API reported 25,814 "active" covenants while the
// balance refresher had found 2,026 funded and 30,387 verified EMPTY out of 32,413 it had checked.
// The backend now serves three explicit states per covenant (`funding_state`, `current_balance_kas`,
// `balance_checked_at`). Fixing the API while a page still reads `amount_kaspa` would only move the
// lie, so every surface that makes a "this holds N KAS" or "this is active" claim goes through here.
//
// # The rule
//
// There are THREE states and collapsing any two of them is the bug:
//   funded      - we asked the chain and there is value there
//   empty       - we asked the chain and there was nothing there (a POSITIVE finding)
//   unverified  - nobody has looked. NOT funded, NOT empty, and never rendered as either.
//
// Nothing here may fall back to `amount_kaspa` or `is_active` to invent one of the first two.

/** The three states, as served by the backend. */
export const FUNDED = 'funded';
export const EMPTY = 'empty';
export const UNVERIFIED = 'unverified';

/**
 * A covenant's funding state.
 *
 * Prefers the backend's own `funding_state`. Falls back to deriving it from the same two liveness
 * columns the backend derives it from, so an older payload still classifies correctly. It never
 * falls through to `amount_kaspa` or `is_active`: a covenant we have not checked is UNVERIFIED,
 * full stop.
 *
 * @param {object} cov covenant record from the API
 * @returns {'funded'|'empty'|'unverified'}
 */
export function fundingState(cov) {
  if (!cov) return UNVERIFIED;
  const served = cov.funding_state;
  if (served === FUNDED || served === EMPTY || served === UNVERIFIED) return served;

  const checkedAt = Number(cov.balance_checked_at) || 0;
  const bal = cov.current_balance_kas;
  if (checkedAt <= 0) return UNVERIFIED;
  if (bal === null || bal === undefined || Number.isNaN(Number(bal))) return UNVERIFIED;
  return Number(bal) > 0 ? FUNDED : EMPTY;
}

/**
 * The balance to DISPLAY, in KAS, or null when nobody has verified this covenant.
 *
 * null is not "zero" and not "loading" - it means the caller must say "not verified" rather than
 * print a number. Deliberately never returns `amount_kaspa`.
 *
 * @returns {number|null}
 */
export function displayBalanceKas(cov) {
  const state = fundingState(cov);
  if (state === UNVERIFIED) return null;
  if (state === EMPTY) return 0;
  const bal = Number(cov?.current_balance_kas);
  return Number.isFinite(bal) ? bal : null;
}

/**
 * The deploy-time figure, for surfaces that legitimately want it (a "funded at deploy" column, a
 * historical chart). Named so no caller can reach for it by accident and call it a balance.
 */
export function deployTimeKas(cov) {
  const n = Number(cov?.amount_kaspa);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Fold a FRESHER client-side live balance (Explorer's useLiveBalances, read straight from a public
 * Kaspa node) into the server's state.
 *
 * A successful live read wins, because it is newer than the refresher's last pass. A failed or
 * in-flight read changes nothing - a transport hiccup must never downgrade a covenant the server
 * has verified, and must never promote one it has not.
 *
 * @param {object} cov
 * @param {{status?:string, sompi?:number|null}} [live]
 * @returns {'funded'|'empty'|'unverified'}
 */
export function fundingStateWithLive(cov, live) {
  // typeof guard, not Number() coercion: Number(null) and Number('') are both 0,
  // so a public node answering {"sompi": null} would otherwise read as a verified
  // EMPTY (spent) finding. A non-numeric live reading must change nothing.
  if (live && live.status === 'ok' && typeof live.sompi === 'number' && Number.isFinite(live.sompi)) {
    return live.sompi > 0 ? FUNDED : EMPTY;
  }
  return fundingState(cov);
}

/** As `displayBalanceKas`, but a successful live reading wins. Same typeof guard as above. */
export function displayBalanceWithLive(cov, live) {
  if (live && live.status === 'ok' && typeof live.kas === 'number' && Number.isFinite(live.kas)) return live.kas;
  return displayBalanceKas(cov);
}

/**
 * Funding for a hosted page whose coin may have hopped off the genesis UTXO.
 * A successful live read of the current lock address wins. A published kit
 * figure stands in only when that live read did not answer.
 */
export function hopAwareFunding({ cov, live, kitKas } = {}) {
  if (live && live.status === 'ok' && typeof live.sompi === 'number' && Number.isFinite(live.sompi)) {
    const kas = typeof live.kas === 'number' && Number.isFinite(live.kas) ? live.kas : live.sompi / 1e8;
    return { state: live.sompi > 0 ? FUNDED : EMPTY, kas };
  }
  if (Number(kitKas) > 0) return { state: FUNDED, kas: Number(kitKas) };
  return { state: fundingState(cov), kas: displayBalanceKas(cov) };
}

/**
 * The user-facing label for a state. Three states, three distinct words - if two ever collapse, a
 * reader cannot tell a funded covenant from a drained one.
 */
export function fundingLabel(state) {
  if (state === FUNDED) return 'ACTIVE';
  if (state === EMPTY) return 'SPENT';
  return 'UNVERIFIED';
}

/**
 * Format a KAS balance for display, or the honest placeholder when there is nothing to show.
 *
 * The placeholder is "N/A", never "0": rendering unknown as zero is the same class of lie as
 * rendering it as funded, just in the other direction.
 */
export function formatBalanceKas(kas, { unknown = 'N/A' } = {}) {
  if (kas === null || kas === undefined || !Number.isFinite(Number(kas))) return unknown;
  return Number(kas).toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/**
 * The address that holds the KAS this page is calling locked.
 * When the shown balance is the indexed address's own checked balance, this is empty
 * and the page keeps that address. When the coin has moved, the continuation address
 * is the one beside the amount. The indexed address stays a separate fact.
 */
export function holdingAddressFor({ covenant, lockedKas, liveFollow, followBal } = {}) {
  const indexed = String(covenant?.address || '').trim();
  const indexedBal = displayBalanceKas(covenant);
  const shown = lockedKas == null || !Number.isFinite(Number(lockedKas)) ? null : Number(lockedKas);
  if (indexedBal == null || shown == null || shown === indexedBal) return '';
  const follow = Number(followBal) > 0 ? String(liveFollow?.address || '').trim() : '';
  const configured = String(covenant?.custom_ui_config?.theme?.live_lock?.address || '').trim();
  const next = follow || configured;
  if (!next || next === indexed) return '';
  return next;
}

/**
 * Format a COUNT that the backend may legitimately serve as null.
 *
 * `/status` and `/stats` serve the liveness counts as null when the database query failed, on
 * purpose: "0 funded, 0 unverified" reads as a fully-checked corpus holding nothing, which is a
 * confident lie, whereas null is readable as "could not answer". `Number(null) || 0` would throw
 * that away and print the lie, so counts go through here instead.
 */
export function formatCount(n, { unknown = 'N/A' } = {}) {
  if (n === null || n === undefined) return unknown;
  const v = Number(n);
  if (!Number.isFinite(v)) return unknown;
  return v.toLocaleString('en-US');
}

/**
 * The one-line caption that makes a funded count readable: how many rows it rests on.
 *
 * A bare "2,026 active" is what the old site served. "2,026 funded · 9,607 unchecked" is the same
 * number with its own coverage attached, and a reader can tell the difference between a complete
 * survey and a partial one.
 */
export function fundingCoverageNote(summary) {
  const funded = summary?.funded_covenants ?? summary?.active_covenants;
  if (funded === null || funded === undefined) return 'funding not verified';
  const unverified = summary?.unverified_covenants;
  if (unverified === null || unverified === undefined) {
    return `${formatCount(funded)} verified funded`;
  }
  if (Number(unverified) === 0) {
    return `${formatCount(funded)} funded, all checked`;
  }
  return `${formatCount(funded)} funded, ${formatCount(unverified)} unchecked`;
}
