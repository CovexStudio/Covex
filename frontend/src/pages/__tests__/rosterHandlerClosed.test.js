import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const rust = readFileSync(fileURLToPath(new URL('../../../../backend/src/parimutuel.rs', import.meta.url)), 'utf8');
const locks = readFileSync(fileURLToPath(new URL('../../lib/deployLocks.js', import.meta.url)), 'utf8');

// The backend keeps its own sentence (owned by the build session). The visitor copy uses the
// neutral sentence (R4-G3). Both stay pinned.
const BACKEND_REASON = 'Parimutuel markets are recovery-only because the current covenant does not bind every settlement input to a funded roster ticket. New joins, freezes, locks, and settlement broadcasts are disabled. Locked buyers retain the CSV refund path.';
const REASON = 'This kind is recovery-only. New locks, joins and settlement broadcasts are disabled. Locked holders keep the CSV refund path.';

function windowAt(needle, len) {
  const start = rust.indexOf(needle);
  expect(start, needle).toBeGreaterThan(-1);
  const selfAt = rust.indexOf('fn roster_funding_actions_stay_closed_while_funding_flags_stay_on');
  expect(start).toBeLessThan(selfAt);
  return rust.slice(start, Math.min(start + len, selfAt));
}

describe('roster handlers refuse new funding without flipping the flags', () => {
  it('keeps both funding functions true and the named settlement gate', () => {
    expect(rust).toContain('fn new_market_funding_enabled() -> bool {\n    true\n}');
    expect(rust).toContain('fn settlement_broadcast_enabled() -> bool {\n    true\n}');
    expect(rust).toContain('fn roster_funding_closed() -> bool {\n    true\n}');
    expect(rust).toContain('fn named_settlement_block');
    expect(rust).toContain(BACKEND_REASON);
    expect(locks).toContain(`parimutuel_bid: '${REASON}'`);
    const settle = windowAt('async fn settle_handler', 450);
    expect(settle).not.toContain('roster_funding_closed');
    expect(settle).toContain('settlement_broadcast_enabled');
  });

  it('returns the recovery sentence before create, join, freeze, and an intent lock', () => {
    for (const name of [
      'async fn create_challenge_handler',
      'async fn create_handler',
      'async fn join_challenge_handler',
      'async fn join_handler',
      'async fn freeze_challenge_handler',
      'async fn freeze_handler',
      'async fn freeze_market',
    ]) {
      const head = windowAt(name, 700);
      const gate = head.indexOf('if roster_funding_closed()');
      expect(gate, name).toBeGreaterThan(-1);
      const flag = head.indexOf('new_market_funding_enabled');
      if (flag !== -1) expect(gate).toBeLessThan(flag);
    }

    const spec = windowAt('if bid_state == Some("intent")', 500);
    expect(spec.indexOf('if roster_funding_closed()')).toBeLessThan(spec.indexOf('!new_market_funding_enabled()'));
    expect(spec.indexOf('recovery_only_refusal()')).toBeGreaterThan(-1);

    const locked = windowAt('let cur = bid.get("state")', 450);
    expect(locked.indexOf('roster_funding_closed()')).toBeLessThan(locked.indexOf('!new_market_funding_enabled()'));
    expect(locked).toContain('PARIMUTUEL_RECOVERY_ONLY_REASON');

    const selfAt = rust.indexOf('fn roster_funding_actions_stay_closed_while_funding_flags_stay_on');
    expect(rust.indexOf('else if bid_state != Some("locked")')).toBeGreaterThan(-1);
    expect(rust.indexOf('else if bid_state != Some("locked")')).toBeLessThan(selfAt);
  });

  it('stamps the recovery sentence on catalogue JSON without flipping the flags', () => {
    const between = (start, end) => {
      const at = rust.indexOf(start);
      expect(at, start).toBeGreaterThan(-1);
      const stop = rust.indexOf(end, at + start.length);
      expect(stop, end).toBeGreaterThan(at);
      return rust.slice(at, stop);
    };
    const stamps = (start, end) => between(start, end).split('stamp_roster_catalogue(').length - 1;
    expect(stamps('async fn create_handler', 'async fn reconcile_market_ticket_spends')).toBe(1);
    expect(stamps('async fn list_handler', 'async fn get_handler')).toBe(2);
    expect(stamps('async fn load_market', 'async fn join_challenge_handler')).toBe(1);
    expect(stamps('async fn event_index_handler', 'async fn attestor_monitor_handler')).toBe(1);
    expect(stamps('async fn settle_handler', 'fn reconcile_action')).toBe(0);
    const stampFn = between('fn stamp_roster_catalogue', 'fn recovery_only_refusal');
    expect(stampFn).not.toContain('recovery_only');
    expect(stampFn).toContain('PARIMUTUEL_RECOVERY_ONLY_REASON');
    expect(between('async fn list_handler', 'async fn get_handler')).toContain('"recovery_only": false');
    expect(between('async fn load_market', 'async fn join_challenge_handler')).toContain('"recovery_only": false');
    expect(between('async fn event_index_handler', 'async fn attestor_monitor_handler')).toContain('"recovery_only": false');
    expect(rust).not.toContain('"capability_reason": Value::Null');
  });

  it('closes ticket buying on the event projection without changing its lifecycle inputs', () => {
    const start = rust.indexOf('fn market_event_projection');
    const end = rust.indexOf('fn effective_resolution_daa', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const projection = rust.slice(start, end);
    expect(projection).toContain('funding_enabled: new_market_funding_enabled()');
    expect(projection).toContain('if roster_funding_closed()');
    expect(projection).toContain('event.buy_actions_enabled = false');
    expect(projection).not.toContain('event.event_lifecycle');
  });
});
