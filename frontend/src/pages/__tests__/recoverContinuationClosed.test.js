import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { outputBindingClosed } from '../../lib/deployLocks.js';

const recover = readFileSync(fileURLToPath(new URL('../Recover.jsx', import.meta.url)), 'utf8');

const KEEP_CLOSED = 'Refreshing lock stays closed on this page. This page will not move that coin.';
const LIST_CLOSED = 'Pay list stays closed on this page. This page will not move that coin.';

function sliceBetween(source, start, end) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a + start.length);
  expect(a, start).toBeGreaterThan(-1);
  expect(b, end).toBeGreaterThan(a);
  return source.slice(a, b);
}

describe('pay list and refreshing lock stay closed on Recover', () => {
  it('returns the closed sentence before a key is read or a spend is built', () => {
    expect(recover).toContain(KEEP_CLOSED);
    expect(recover).toContain(LIST_CLOSED);
    for (const item of ['your key', 'a hash', 'a time lock', 'output age', 'a sealed payment', 'a two-key channel', 'several keys', 'a dead man&apos;s switch', 'a time-decaying lock', 'a conditional outcome', 'a ticket refund']) {
      expect(recover).toContain(item);
    }
    expect(recover).toContain('This page cannot spend a pay list or a refreshing lock.');
    expect(recover).toContain('pay one key and two-key escrow');
    expect(recover).not.toContain('stay closed until output binding is on');
    expect(recover).toContain("keep: 'Refreshing lock stays closed on this page. This page will not move that coin.'");
    expect(recover).toContain("whitelist: 'Pay list stays closed on this page. This page will not move that coin.'");

    const block = sliceBetween(recover, 'const blockReason = useMemo(() => {', 'const run = async');
    const gate = block.indexOf('if (CONTINUATION_RECOVERY_CLOSED[kind]) return CONTINUATION_RECOVERY_CLOSED[kind];');
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(block.indexOf("kind === 'parimutuel_bid' && branch === 'settle'"));
    expect(gate).toBeLessThan(block.indexOf('bakedFee'));

    const runBody = sliceBetween(recover, 'const run = async (mode', 'const actionsDisabled');
    const runGate = runBody.indexOf('if (CONTINUATION_RECOVERY_CLOSED[kind])');
    expect(runGate).toBeGreaterThan(-1);
    expect(runGate).toBeLessThan(runBody.indexOf('resolvePrivKey'));
    expect(runGate).toBeLessThan(runBody.indexOf('buildUnsignedSpend'));
    expect(runGate).toBeLessThan(runBody.indexOf('broadcast(tx'));
    expect(runBody.slice(runGate, runGate + 180)).toContain('throw new Error(CONTINUATION_RECOVERY_CLOSED[kind])');

    expect(recover).toContain('data-continuation-recover="closed"');
    expect(recover).toContain('disabled={!!CONTINUATION_RECOVERY_CLOSED[kind]}');
    expect(recover).toContain("{ value: 'claim', label: 'Refresh this lock' }");
    expect(recover).toContain("{ value: 'claim', label: 'Pay a listed address' }");
    expect(recover).toContain("{ value: 'claim', label: 'Spend with your key' }");
    expect(recover).toContain("{ value: 'refund', label: 'Return this ticket after it ages' }");
    expect(recover).toContain('data-pari-settle="closed"');
    expect(recover).toContain('data-pool-claim="closed"');
    expect(recover).toContain("winner_bound: outputBindingClosed('winner_bound')");
    expect(recover).toContain("escrow_bound: outputBindingClosed('escrow_bound')");
    expect(outputBindingClosed('winner_bound')).toBe('');
    expect(outputBindingClosed('escrow_bound')).toBe('');
  });
});
